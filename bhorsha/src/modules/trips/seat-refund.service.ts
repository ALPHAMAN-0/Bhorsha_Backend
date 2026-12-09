import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import { PAID_ABOVE_FARE, PAID_AFTER_CASH, PaymentsService } from '../ledger/payments.service.js';

const CHECK_EVERY_MS = 3 * 60_000;

/** Why a seat's bKash payment goes back, by how the seat ended. */
const REASONS = {
  CANCELLED: 'The seat was cancelled before the trip',
  NO_SHOW: 'The rider did not come (no-show)',
  OVERPAID: PAID_ABOVE_FARE,
  DROPPED: PAID_AFTER_CASH,
} as const;

/** Paid, unsettled seats read per page, and at most this many pages per check. */
const BATCH = 200;
const MAX_PAGES = 50;

/**
 * Gives back a seat's bKash payment when the seat no longer needs it: cancelled (by the rider,
 * the driver, a new booking or a joined ride), a no-show, or a fare that came to less than the
 * payment. Trips knows how seats end; ledger knows what a payment holds. Neither reads the
 * other's tables: trips asks ledger which paid seats are unsettled, then checks its own.
 *
 * Cancel, no-show and drop-off call refundSoon after their commit; every 3 minutes check() finds
 * the rest (a replaced booking, a payment that went through after the cancel, a crash).
 */
@Injectable()
export class SeatRefundService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('SeatRefunds');
  private readonly job = new IntervalJob('SeatRefunds', CHECK_EVERY_MS, () => this.check());

  constructor(
    private readonly dataSource: DataSource,
    private readonly payments: PaymentsService,
  ) {}

  onApplicationBootstrap(): void {
    this.job.start(90_000);
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  /** After a commit that closed seats: refund what they hold, without making the caller wait. */
  refundSoon(passengerIds: number[], why: keyof typeof REASONS): void {
    for (const id of passengerIds) {
      void this.payments
        .refundHeldFare(id, REASONS[why])
        .catch((error: Error) => this.logger.warn(`Seat ${id}: ${error.message}; the next check tries again`));
    }
  }

  /** Paid seats that ended without using their payment: refunds them. Returns how many were. */
  async check(): Promise<number> {
    let refunded = 0;
    let after = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const unsettled = await this.payments.unsettledPaidSeats(after, BATCH);
      if (unsettled.length === 0) {
        break;
      }
      after = unsettled[unsettled.length - 1].intentId;
      // DROPPED: a drop-off that never saw this payment (it started at that very moment) took the
      // fare in cash. refundHeldFare gives back only what the payment still holds.
      const closed: { id: number; status: 'CANCELLED' | 'NO_SHOW' | 'DROPPED' }[] = await this.dataSource.query(
        `SELECT id, status FROM ride_passengers WHERE id = ANY ($1) AND status IN ('CANCELLED', 'NO_SHOW', 'DROPPED')`,
        [unsettled.map((seat) => seat.passengerId)],
      );
      for (const seat of closed) {
        const done = await this.payments
          .refundHeldFare(seat.id, REASONS[seat.status])
          .catch((error: Error) => this.logger.warn(`Seat ${seat.id}: ${error.message}`));
        refunded += done ? 1 : 0;
      }
      if (unsettled.length < BATCH) {
        break;
      }
    }
    return refunded;
  }
}
