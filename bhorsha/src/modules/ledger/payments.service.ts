import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, QueryFailedError } from 'typeorm';
import type { Page } from '../../common/dto/page.js';
import { type AuthUser, isStaff } from '../../common/guards/auth-user.js';
import { paisaToTk } from '../../common/money.js';
import { inTransaction } from '../../common/transaction.js';
import { TransferKind } from './accounts.js';
import { PaymentPurpose, PaymentStatus } from './entities/payment-intent.entity.js';
import { LedgerService } from './ledger.service.js';
import {
  type IntentRow,
  type PaymentView,
  type RefundRow,
  type RefundView,
  toPaymentView,
  toRefundView,
} from './payment-views.js';
import { refundPaid } from './postings.js';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
  type ProviderPayment,
  type ProviderRefund,
} from './providers/payment-provider.js';

/** The app whose return page the checkout goes back to. */
export enum ReturnTo {
  WEB = 'WEB',
  DRIVER_APP = 'DRIVER_APP',
}

export interface StartPayment {
  purpose: PaymentPurpose;
  payerUserId: number;
  /** The seat, for a RIDE_FARE. */
  ridePassengerId?: number | null;
  amountPaisa: number;
  /** The web app when left out. */
  returnTo?: ReturnTo;
}

export interface RefundRequest {
  intentId: number;
  amountPaisa: number;
  reason: string;
  caseId?: number | null;
  /** Who asked; null for an automatic refund. */
  requestedBy: number | null;
  /**
   * An automatic refund of money a seat no longer needs: at most what the payment still holds
   * (nothing a drop-off shared out), and nothing at all if it holds nothing.
   */
  heldOnly?: boolean;
}

export interface PaymentFilter {
  status?: PaymentStatus;
  purpose?: PaymentPurpose;
  page: number;
  limit: number;
}

/** Why a payment that went through after the drop-off is given back. */
export const PAID_AFTER_CASH = 'Paid by bKash after the fare was paid in cash';
/** Why the part of a payment above the fare is given back. */
export const PAID_ABOVE_FARE = 'The fare came to less than the bKash payment';

/** A payment no one finished (the payer left, or the API stopped mid-way) after this long. */
/**
 * A refund of payment i that the provider refused in the last day. Automatic refunds wait a day
 * before trying again, so a refusal doesn't become a new refund every few minutes.
 */
export const REFUND_REFUSED_LATELY = `SELECT 1 FROM payment_refunds r
  WHERE r.payment_intent_id = i.id AND r.status = 'FAILED' AND r.completed_at > now() - interval '1 day'`;

const STUCK_WITHOUT_PROVIDER = 2 * 60_000;

const INSERT_INTENT_SQL = `
INSERT INTO payment_intents (purpose, payer_user_id, ride_passenger_id, amount_paisa, provider, expires_at)
VALUES ($1, $2, $3, $4, $5, now() + $6::interval)
RETURNING *`;

/**
 * Payment intents: start, confirm and refund a payment through the provider (bKash, or the
 * fake one), for a seat's fare (RIDE_FARE) or a driver's dues (DRIVER_DUES). README §14.
 *
 * The provider is never called while a database transaction is open:
 *   1. save the intent (or refund) as PENDING;
 *   2. call the provider, with no transaction open;
 *   3. in one transaction: UPDATE ... WHERE status = 'PENDING' and post the ledger transfer.
 * If the API stops between 2 and 3, PaymentSweepService finishes it.
 *
 * The payer coming back from the checkout is only a hint: confirm() asks the provider for the
 * real status before recording anything, and the status guard plus the ledger's business key
 * make a repeated confirm record nothing more.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger('Payments');
  private readonly returnUrls: Record<ReturnTo, string>;
  private readonly expireMinutes: number;

  constructor(
    private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    config: ConfigService,
  ) {
    const web = config.get<string>('PAYMENT_RETURN_URL', 'http://localhost:3001/payments/return');
    // The two apps are on different addresses, and a driver is logged in only on theirs.
    this.returnUrls = { WEB: web, DRIVER_APP: config.get<string>('DRIVER_PAYMENT_RETURN_URL') || web };
    this.expireMinutes = Number(config.get('PAYMENT_EXPIRE_MINUTES', 30));
  }

  // ------------------------------------------------------------------ start

  /**
   * Starts a payment and returns its checkout URL. Pressing "pay" again while a payment is
   * open returns the same checkout; a seat that is already paid is a 409.
   */
  async start(input: StartPayment): Promise<PaymentView> {
    const live = await this.liveIntent(input);
    if (live) {
      const open = live.status === PaymentStatus.PENDING && live.checkout_url !== null && new Date(live.expires_at) > new Date();
      if (open && Number(live.amount_paisa) === input.amountPaisa) {
        return this.view(live);
      }
      let now: IntentRow;
      try {
        now = await this.resolvePending(live);
      } catch (error) {
        if (error instanceof HttpException || error instanceof QueryFailedError) {
          throw error;
        }
        // As in confirm(): bKash did not answer. The earlier payment may still go through, so
        // no new one starts (and no cash yet).
        this.logger.warn(`Payment ${live.id}: the provider did not answer (${(error as Error).message})`);
        throw new ServiceUnavailableException('bKash is not answering about your earlier payment: try again in a minute');
      }
      if (now.status === PaymentStatus.SUCCEEDED) {
        throw new ConflictException(
          input.purpose === PaymentPurpose.RIDE_FARE ? 'This seat is already paid' : 'Your earlier dues payment went through',
        );
      }
      if (now.status === PaymentStatus.PENDING) {
        throw new ConflictException(
          `A payment of Tk ${paisaToTk(now.amount_paisa)} is still open: finish it, or wait until it expires`,
        );
      }
    }

    const [intent] = await this.rows<IntentRow>(INSERT_INTENT_SQL, [
      input.purpose,
      input.payerUserId,
      input.ridePassengerId ?? null,
      input.amountPaisa,
      this.provider.name,
      `${this.expireMinutes} minutes`,
    ]);
    let checkout: { providerRef: string; checkoutUrl: string };
    try {
      checkout = await this.provider.createCheckout({
        invoice: String(intent.id),
        amountPaisa: input.amountPaisa,
        payerReference: String(input.payerUserId),
        returnUrl: this.returnUrls[input.returnTo ?? ReturnTo.WEB],
      });
    } catch (error) {
      this.logger.warn(`Payment ${intent.id}: the provider did not start it (${(error as Error).message})`);
      await this.close(intent.id, PaymentStatus.FAILED, 'The provider did not start the payment');
      throw new ServiceUnavailableException('bKash is not answering: try again, or pay the driver in cash');
    }
    const [started] = await this.rows<IntentRow>(
      `UPDATE payment_intents SET provider_ref = $2, checkout_url = $3
        WHERE id = $1 AND status = 'PENDING' RETURNING *`,
      [intent.id, checkout.providerRef, checkout.checkoutUrl],
    );
    return this.view(started ?? (await this.findIntent(intent.id)));
  }

  // ---------------------------------------------------------------- confirm

  /**
   * The payer is back from the checkout: ask the provider, then record the result. hint is what
   * the checkout said (success, failure or cancel); a payment the payer cancelled is not
   * captured. Confirming a finished payment just returns it.
   */
  async confirm(user: AuthUser, id: number, hint?: string): Promise<PaymentView> {
    const intent = await this.findIntent(id);
    this.assertCanSee(user, intent);
    if (intent.status !== PaymentStatus.PENDING) {
      return this.view(intent);
    }
    if (!intent.provider_ref) {
      throw new ConflictException('This payment was not started at bKash: start a new one');
    }
    // Only the payer's own checkout can call a payment off: staff confirming just asks bKash.
    const givenUp = intent.payer_user_id === user.id && (hint === 'cancel' || hint === 'failure');
    let result: ProviderPayment;
    try {
      result = givenUp ? await this.abandoned(intent.provider_ref) : await this.provider.complete(intent.provider_ref);
    } catch (error) {
      this.logger.warn(`Payment ${id}: the provider did not answer (${(error as Error).message})`);
      throw new ServiceUnavailableException('bKash is not answering: your payment is safe, try again in a minute');
    }
    return this.view(await this.apply(intent, result));
  }

  /**
   * Asks the provider about a PENDING payment and records the answer: SUCCEEDED, FAILED, or
   * EXPIRED once its time is up. Used by start() and the sweep.
   */
  async resolvePending(intent: IntentRow): Promise<IntentRow> {
    if (intent.status !== PaymentStatus.PENDING) {
      return intent;
    }
    if (!intent.provider_ref) {
      // Saved, but the provider never got it (it failed, or the API stopped in between).
      const stuck = Date.now() - new Date(intent.created_at).getTime() > STUCK_WITHOUT_PROVIDER;
      return stuck ? this.close(intent.id, PaymentStatus.FAILED, 'The payment was never started at the provider') : intent;
    }
    return this.apply(intent, await this.provider.complete(intent.provider_ref));
  }

  // ----------------------------------------------------------------- refund

  /**
   * Refunds all or part of a successful payment (FR-PA-4): reserves the amount and records the
   * refund owed, asks the provider, then records the result. Returns null when an automatic
   * refund turns out not to be needed.
   */
  async refund(request: RefundRequest): Promise<RefundView | null> {
    const reserved = await inTransaction(this.dataSource, async (tx) => {
      const intent = await tx.one<IntentRow>('SELECT * FROM payment_intents WHERE id = $1 FOR UPDATE', [request.intentId]);
      if (!intent) {
        throw new NotFoundException(`Payment ${request.intentId} not found`);
      }
      if (intent.status !== PaymentStatus.SUCCEEDED) {
        if (request.heldOnly) {
          return null;
        }
        throw new ConflictException(`Only a successful payment can be refunded; this one is ${intent.status}`);
      }
      const fare = intent.purpose === PaymentPurpose.RIDE_FARE;
      // The bKash money was shared out at a drop-off: a refund now comes back from the driver too.
      const settled = fare && (await this.ledger.fareSettlement(tx, intent.ride_passenger_id!)).bkash;
      const refundable = Number(intent.amount_paisa) - Number(intent.refunded_paisa);
      const amount = request.heldOnly
        ? Math.min(request.amountPaisa, refundable, fare ? await this.ledger.heldFor(tx, intent.id) : 0)
        : request.amountPaisa;
      if (request.heldOnly && amount <= 0) {
        return null;
      }
      if (amount > refundable) {
        throw new ConflictException(`At most Tk ${paisaToTk(refundable)} of this payment can still be refunded`);
      }
      await tx.rows('UPDATE payment_intents SET refunded_paisa = refunded_paisa + $2 WHERE id = $1', [intent.id, amount]);
      const refund = (await tx.one<RefundRow>(
        `INSERT INTO payment_refunds (payment_intent_id, amount_paisa, reason, case_id, after_settlement, requested_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [intent.id, amount, request.reason, request.caseId ?? null, settled, request.requestedBy],
      ))!;
      await this.ledger.post(tx, {
        kind: TransferKind.REFUND_DUE,
        businessKey: `refund-due:${refund.id}`,
        paymentIntentId: intent.id,
        ridePassengerId: intent.ride_passenger_id,
        createdBy: request.requestedBy,
        memo: request.reason,
        lines: await this.ledger.refundOwedLines(tx, intentRef(intent), amount),
      });
      return { intent, refund };
    });
    if (!reserved) {
      return null;
    }
    return this.sendRefund(reserved.intent, reserved.refund, null);
  }

  /**
   * Asks the provider again about a refund a crash or a timeout left PENDING (the sweep). The
   * provider can tell whether this refund went through only if the payment has no other refund.
   */
  async retryRefund(refund: RefundRow): Promise<RefundView> {
    const [others] = await this.rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM payment_refunds
        WHERE payment_intent_id = $1 AND id <> $2 AND status IN ('PENDING', 'SUCCEEDED')`,
      [refund.payment_intent_id, refund.id],
    );
    return this.sendRefund(await this.findIntent(refund.payment_intent_id), refund, {
      soleRefund: Number(others.count) === 0,
    });
  }

  /**
   * An admin records what the bKash merchant portal shows for a refund left PENDING, because
   * bKash's answer could not tell it from another refund of the payment, or because bKash did not
   * answer for 2 days (the nightly check lists it as STUCK_REFUND). Paid: recorded as if bKash had
   * said so. Not paid: the refund is undone, and support can ask for a new one.
   */
  async resolveRefund(
    refundId: number,
    outcome: { status: 'SUCCEEDED' | 'FAILED'; refundTrxId?: string; note: string },
  ): Promise<RefundView> {
    const [refund] = await this.rows<RefundRow>('SELECT * FROM payment_refunds WHERE id = $1', [refundId]);
    if (!refund) {
      throw new NotFoundException(`Refund ${refundId} not found`);
    }
    if (refund.status !== 'PENDING') {
      throw new ConflictException(`Refund ${refundId} is already ${refund.status}`);
    }
    const done = await this.finishRefund(refundId, {
      status: outcome.status,
      refundRef: outcome.refundTrxId ?? null,
      message: `Checked by an admin: ${outcome.note}`,
    });
    if (done.status !== outcome.status) {
      throw new ConflictException(`Refund ${refundId} was just finished as ${done.status}`);
    }
    return toRefundView(done);
  }

  /**
   * Gives back what a seat's payment still holds once the seat no longer needs it: cancelled, a
   * no-show, paid by bKash after the driver took cash, or paid above a fare that came down.
   * Never call it for a seat that is still riding: its payment is held for the drop-off.
   */
  async refundHeldFare(passengerId: number, reason: string): Promise<RefundView | null> {
    const [intent] = await this.rows<IntentRow>(
      `SELECT * FROM payment_intents WHERE ride_passenger_id = $1 AND purpose = 'RIDE_FARE' AND status = 'SUCCEEDED'`,
      [passengerId],
    );
    if (!intent || Number(intent.refunded_paisa) >= Number(intent.amount_paisa)) {
      return null;
    }
    return this.refund({
      intentId: intent.id,
      amountPaisa: Number(intent.amount_paisa) - Number(intent.refunded_paisa),
      reason,
      requestedBy: null,
      heldOnly: true,
    });
  }

  /**
   * Seats paid by bKash that no drop-off has settled, a page at a time (after the payment id
   * `after`): trips checks which of them are closed (cancelled, a no-show, or dropped off by a
   * drop-off that never saw this payment) and refunds those. A refused refund waits a day.
   */
  async unsettledPaidSeats(after: number, limit: number): Promise<{ intentId: number; passengerId: number }[]> {
    return this.rows<{ intentId: number; passengerId: number }>(
      `SELECT i.id AS "intentId", i.ride_passenger_id AS "passengerId"
         FROM payment_intents i
        WHERE i.purpose = 'RIDE_FARE' AND i.status = 'SUCCEEDED' AND i.settled_at IS NULL
          AND i.refunded_paisa < i.amount_paisa AND i.id > $1
          AND NOT EXISTS (${REFUND_REFUSED_LATELY})
        ORDER BY i.id
        LIMIT $2`,
      [after, limit],
    );
  }

  // ------------------------------------------------------------------ reads

  async findAll(filter: PaymentFilter): Promise<Page<PaymentView>> {
    const where = `($1::payment_status IS NULL OR status = $1) AND ($2::payment_purpose IS NULL OR purpose = $2)`;
    const params = [filter.status ?? null, filter.purpose ?? null];
    const rows = await this.rows<IntentRow>(
      `SELECT * FROM payment_intents WHERE ${where} ORDER BY id DESC LIMIT $3 OFFSET $4`,
      [...params, filter.limit, (filter.page - 1) * filter.limit],
    );
    const [{ total }] = await this.rows<{ total: number }>(
      `SELECT count(*)::int AS total FROM payment_intents WHERE ${where}`,
      params,
    );
    return { data: await this.views(rows), meta: { page: filter.page, limit: filter.limit, total } };
  }

  /** The user's own payments and their refunds, newest first. */
  async findMine(userId: number, page: number, limit: number): Promise<Page<PaymentView>> {
    const rows = await this.rows<IntentRow>(
      'SELECT * FROM payment_intents WHERE payer_user_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3',
      [userId, limit, (page - 1) * limit],
    );
    const [{ total }] = await this.rows<{ total: number }>(
      'SELECT count(*)::int AS total FROM payment_intents WHERE payer_user_id = $1',
      [userId],
    );
    return { data: await this.views(rows), meta: { page, limit, total } };
  }

  async findOne(user: AuthUser, id: number): Promise<PaymentView> {
    const intent = await this.findIntent(id);
    this.assertCanSee(user, intent);
    return this.view(intent);
  }

  async findIntent(id: number): Promise<IntentRow> {
    const [intent] = await this.rows<IntentRow>('SELECT * FROM payment_intents WHERE id = $1', [id]);
    if (!intent) {
      throw new NotFoundException(`Payment ${id} not found`);
    }
    return intent;
  }

  // ---------------------------------------------------------------- helpers

  /** The payer, or Admin and Support. */
  private assertCanSee(user: AuthUser, intent: IntentRow): void {
    if (intent.payer_user_id !== user.id && !isStaff(user)) {
      throw new ForbiddenException('This is not your payment');
    }
  }

  /** The open or paid payment of the same seat, or the driver's open dues payment. */
  private async liveIntent(input: StartPayment): Promise<IntentRow | undefined> {
    const [row] =
      input.purpose === PaymentPurpose.RIDE_FARE
        ? await this.rows<IntentRow>(
            `SELECT * FROM payment_intents
              WHERE ride_passenger_id = $1 AND purpose = 'RIDE_FARE' AND status IN ('PENDING', 'SUCCEEDED')`,
            [input.ridePassengerId],
          )
        : await this.rows<IntentRow>(
            `SELECT * FROM payment_intents WHERE payer_user_id = $1 AND purpose = 'DRIVER_DUES' AND status = 'PENDING'`,
            [input.payerUserId],
          );
    return row;
  }

  /** A checkout the payer cancelled or failed: not captured, so it ends as FAILED. */
  private async abandoned(providerRef: string): Promise<ProviderPayment> {
    const status = await this.provider.getStatus(providerRef);
    return status.status === 'PENDING'
      ? { ...status, status: 'FAILED', message: 'The payer cancelled or failed at the checkout' }
      : status;
  }

  /** Records what the provider said. Only the request that moves the intent out of PENDING posts. */
  private async apply(intent: IntentRow, result: ProviderPayment): Promise<IntentRow> {
    if (result.status === 'PENDING') {
      return new Date(intent.expires_at) <= new Date()
        ? this.close(intent.id, PaymentStatus.EXPIRED, result.message ?? 'Not paid in time')
        : intent;
    }
    if (result.status === 'FAILED') {
      return this.close(intent.id, PaymentStatus.FAILED, result.message ?? 'The provider declined the payment');
    }
    if (result.amountPaisa !== null && result.amountPaisa !== Number(intent.amount_paisa)) {
      // Never record an amount we did not ask for. The nightly check lists it (paid at the
      // provider, not here), and an admin refunds it from the bKash merchant portal.
      this.logger.error(`Payment ${intent.id}: the provider took ${result.amountPaisa} paisa, not ${intent.amount_paisa}`);
      return this.close(
        intent.id,
        PaymentStatus.FAILED,
        `bKash took Tk ${paisaToTk(result.amountPaisa)}, not Tk ${paisaToTk(intent.amount_paisa)}: it will be refunded to you`,
      );
    }
    const done = await inTransaction(this.dataSource, async (tx) => {
      const row = await tx.one<IntentRow>(
        `UPDATE payment_intents
            SET status = 'SUCCEEDED', provider_trx_id = coalesce($2, provider_trx_id), failure_reason = NULL,
                completed_at = now()
          WHERE id = $1 AND status = 'PENDING'
         RETURNING *`,
        [intent.id, result.trxId],
      );
      if (!row) {
        return null; // another request (or the sweep) got there first
      }
      await this.ledger.recordPayment(tx, intentRef(row));
      // The drop-off marks the seat's payment settled under this row's lock, so the row says
      // whether the fare was settled (in cash) before this payment went through.
      return { row, settledBefore: row.settled_at !== null };
    });
    if (!done) {
      return this.findIntent(intent.id);
    }
    if (done.settledBefore) {
      // The seat was dropped off (and its fare taken in cash) before this payment went through.
      await this.refundHeldFare(done.row.ride_passenger_id!, PAID_AFTER_CASH).catch((error: Error) =>
        this.logger.error(`Payment ${intent.id}: the refund after a cash fare failed (${error.message}); the sweep tries again`),
      );
      return this.findIntent(intent.id);
    }
    return done.row;
  }

  /** PENDING -> FAILED or EXPIRED; returns the row as it is now. */
  private async close(id: number, status: PaymentStatus, reason: string): Promise<IntentRow> {
    const [row] = await this.rows<IntentRow>(
      `UPDATE payment_intents SET status = $2, failure_reason = $3, completed_at = now()
        WHERE id = $1 AND status = 'PENDING' RETURNING *`,
      [id, status, reason.slice(0, 300)],
    );
    return row ?? this.findIntent(id);
  }

  private async sendRefund(
    intent: IntentRow,
    refund: RefundRow,
    retry: { soleRefund: boolean } | null,
  ): Promise<RefundView> {
    let outcome: ProviderRefund;
    try {
      outcome = await this.provider.refund({
        providerRef: intent.provider_ref!,
        trxId: intent.provider_trx_id,
        amountPaisa: Number(refund.amount_paisa),
        reason: refund.reason,
        refundId: refund.id,
        retry: retry !== null,
        soleRefund: retry?.soleRefund,
      });
    } catch (error) {
      this.logger.warn(`Refund ${refund.id}: the provider did not answer (${(error as Error).message}); the sweep tries again`);
      return toRefundView(refund);
    }
    return toRefundView(await this.finishRefund(refund.id, outcome));
  }

  /**
   * The provider's answer to a refund. Paid: the money leaves REFUNDS_PAYABLE, and a payment
   * refunded in full becomes REFUNDED. Refused: the reservation and the refund owed are undone.
   */
  private async finishRefund(refundId: number, outcome: ProviderRefund): Promise<RefundRow> {
    if (outcome.status === 'PENDING') {
      return (await this.rows<RefundRow>('SELECT * FROM payment_refunds WHERE id = $1', [refundId]))[0];
    }
    return inTransaction(this.dataSource, async (tx) => {
      const refund = await tx.one<RefundRow>(
        `UPDATE payment_refunds SET status = $2, provider_refund_ref = $3, failure_reason = $4, completed_at = now()
          WHERE id = $1 AND status = 'PENDING' RETURNING *`,
        [
          refundId,
          outcome.status,
          outcome.refundRef,
          outcome.status === 'FAILED' ? (outcome.message ?? 'The provider refused the refund').slice(0, 300) : null,
        ],
      );
      if (!refund) {
        return (await tx.one<RefundRow>('SELECT * FROM payment_refunds WHERE id = $1', [refundId]))!;
      }
      const intent = (await tx.one<IntentRow>('SELECT * FROM payment_intents WHERE id = $1 FOR UPDATE', [
        refund.payment_intent_id,
      ]))!;
      if (refund.status === 'SUCCEEDED') {
        await this.ledger.post(tx, {
          kind: TransferKind.REFUND_PAID,
          businessKey: `refund-paid:${refund.id}`,
          paymentIntentId: intent.id,
          ridePassengerId: intent.ride_passenger_id,
          memo: refund.reason,
          lines: refundPaid(Number(refund.amount_paisa)),
        });
        const open = await tx.one(`SELECT 1 FROM payment_refunds WHERE payment_intent_id = $1 AND status = 'PENDING'`, [intent.id]);
        if (!open && intent.status === PaymentStatus.SUCCEEDED && Number(intent.refunded_paisa) === Number(intent.amount_paisa)) {
          await tx.rows(`UPDATE payment_intents SET status = 'REFUNDED' WHERE id = $1`, [intent.id]);
        }
      } else {
        this.logger.warn(`Refund ${refund.id} of payment ${intent.id} failed: ${refund.failure_reason}`);
        await tx.rows('UPDATE payment_intents SET refunded_paisa = refunded_paisa - $2 WHERE id = $1', [intent.id, refund.amount_paisa]);
        await this.ledger.reverse(tx, {
          originalKey: `refund-due:${refund.id}`,
          businessKey: `refund-failed:${refund.id}`,
          memo: `Refund ${refund.id} failed at the provider`,
          paymentIntentId: intent.id,
        });
      }
      return refund;
    });
  }

  private async view(intent: IntentRow): Promise<PaymentView> {
    return (await this.views([intent]))[0];
  }

  /** Payments with their refunds (one query for the page). */
  private async views(intents: IntentRow[]): Promise<PaymentView[]> {
    if (intents.length === 0) {
      return [];
    }
    const refunds = await this.rows<RefundRow>(
      'SELECT * FROM payment_refunds WHERE payment_intent_id = ANY ($1) ORDER BY id',
      [intents.map((intent) => intent.id)],
    );
    return intents.map((intent) =>
      toPaymentView(
        intent,
        refunds.filter((refund) => refund.payment_intent_id === intent.id),
      ),
    );
  }

  /** One statement outside a transaction, always returning rows (UPDATE ... RETURNING too). */
  private async rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const runner = this.dataSource.createQueryRunner();
    try {
      return (await runner.query(sql, params, true)).records as T[];
    } finally {
      await runner.release();
    }
  }
}

/** What the ledger needs to know about an intent. */
function intentRef(intent: IntentRow) {
  return {
    id: intent.id,
    purpose: intent.purpose,
    payerUserId: intent.payer_user_id,
    ridePassengerId: intent.ride_passenger_id,
    amountPaisa: Number(intent.amount_paisa),
  };
}
