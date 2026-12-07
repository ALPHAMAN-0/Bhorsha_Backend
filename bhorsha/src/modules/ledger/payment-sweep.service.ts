import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import type { IntentRow, RefundRow } from './payment-views.js';
import { PAID_ABOVE_FARE, PAID_AFTER_CASH, PaymentsService, REFUND_REFUSED_LATELY } from './payments.service.js';

const SWEEP_EVERY_MS = 2 * 60_000;
/** How many of each kind one run handles; the next run takes the rest. */
const BATCH = 100;

export interface SweepResult {
  paymentsChecked: number;
  refundsRetried: number;
  heldRefunded: number;
}

/**
 * Finishes what a request left half-done, every 2 minutes:
 * - payments still PENDING after a minute: asks the provider (the payer may have paid and closed
 *   the browser); records SUCCEEDED or FAILED, or EXPIRED once their time is up. One the provider
 *   still can't answer after 2 days is left to the nightly check (STUCK_PENDING) and to support;
 * - refunds still PENDING after 2 minutes: asks the provider again (the same refund id, so it is
 *   never paid twice);
 * - dropped-off seats whose payment still holds money (paid by bKash after the driver took cash,
 *   or above a fare that came down): refunds what is held. Confirm and drop-off do it at once;
 *   this catches a crash or a provider error in between.
 */
@Injectable()
export class PaymentSweepService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('PaymentSweep');
  private readonly job = new IntervalJob('PaymentSweep', SWEEP_EVERY_MS, () => this.sweep());
  /** Where the next sweep goes on among PENDING payments, so a crowd of open ones takes turns. */
  private pendingAfter = 0;

  constructor(
    private readonly dataSource: DataSource,
    private readonly payments: PaymentsService,
  ) {}

  onApplicationBootstrap(): void {
    this.job.start(60_000);
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  async sweep(): Promise<SweepResult> {
    const pending: IntentRow[] = await this.dataSource.query(
      `SELECT * FROM payment_intents
        WHERE status = 'PENDING' AND id > $2
          AND created_at < now() - interval '1 minute' AND created_at > now() - interval '2 days'
        ORDER BY id LIMIT $1`,
      [BATCH, this.pendingAfter],
    );
    this.pendingAfter = pending.length < BATCH ? 0 : pending[pending.length - 1].id;
    for (const intent of pending) {
      await this.payments.resolvePending(intent).catch((error: Error) =>
        this.logger.warn(`Payment ${intent.id}: ${error.message}`),
      );
    }

    const refunds: RefundRow[] = await this.dataSource.query(
      `SELECT * FROM payment_refunds
        WHERE status = 'PENDING'
          AND created_at < now() - interval '2 minutes' AND created_at > now() - interval '2 days'
        ORDER BY id LIMIT $1`,
      [BATCH],
    );
    for (const refund of refunds) {
      await this.payments.retryRefund(refund).catch((error: Error) =>
        this.logger.warn(`Refund ${refund.id}: ${error.message}`),
      );
    }

    // Seats settled in the last week whose payment still holds money: paid after a cash drop-off,
    // or above the fare. A refused refund waits a day.
    const settledHolding: { passengerId: number; sharedOut: boolean }[] = await this.dataSource.query(
      `SELECT i.ride_passenger_id AS "passengerId",
              EXISTS (SELECT 1 FROM ledger_transfers d WHERE d.business_key = 'fare-paid:' || i.ride_passenger_id) AS "sharedOut"
         FROM payment_intents i
        WHERE i.purpose = 'RIDE_FARE' AND i.status = 'SUCCEEDED'
          AND i.settled_at IS NOT NULL AND i.settled_at > now() - interval '7 days'
          AND i.refunded_paisa < i.amount_paisa
          AND NOT EXISTS (${REFUND_REFUSED_LATELY})
          AND (SELECT coalesce(sum(e.amount_paisa), 0)
                 FROM ledger_transfers t
                 JOIN ledger_entries e ON e.transfer_id = t.id
                 JOIN ledger_accounts a ON a.id = e.account_id
                WHERE t.payment_intent_id = i.id AND a.kind = 'FARES_HELD' AND a.owner_user_id IS NULL) < 0
        ORDER BY i.settled_at LIMIT $1`,
      [BATCH],
    );
    for (const seat of settledHolding) {
      await this.payments
        .refundHeldFare(seat.passengerId, seat.sharedOut ? PAID_ABOVE_FARE : PAID_AFTER_CASH)
        .catch((error: Error) => this.logger.warn(`Seat ${seat.passengerId}: ${error.message}`));
    }
    return {
      paymentsChecked: pending.length,
      refundsRetried: refunds.length,
      heldRefunded: settledHolding.length,
    };
  }
}
