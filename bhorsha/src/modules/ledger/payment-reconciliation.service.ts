import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import { paisaToTk } from '../../common/money.js';
import type { IntentRow, RefundRow } from './payment-views.js';
import { PAYMENT_PROVIDER, type PaymentProvider, type ProviderPayment } from './providers/payment-provider.js';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Bangladesh time is UTC+6 all year (no daylight saving). */
const DHAKA_OFFSET_MS = 6 * HOUR_MS;
/** The nightly check runs from 02:00 Dhaka time, for the day before. */
const RUN_AT_DHAKA_HOUR = 2;
/** How many days back the nightly check catches up when the API slept through some (RECONCILE_CATCHUP_DAYS). */
export const DEFAULT_CATCHUP_DAYS = 14;
/** A day that failed is tried again after this long, doubling with each failure up to the cap. */
const RETRY_BASE_MS = 30 * 60_000;
const RETRY_CAP_MS = 6 * HOUR_MS;
/** A refund still PENDING after this long is an ops ticket: the sweep retries for 2 days (REFUND_STUCK_AFTER_HOURS). */
export const DEFAULT_REFUND_STUCK_HOURS = 48;

export type MismatchType =
  | 'PAID_HERE_NOT_AT_PROVIDER'
  | 'PAID_AT_PROVIDER_NOT_HERE'
  | 'AMOUNT_DIFFERS'
  | 'PROVIDER_UNREACHABLE'
  | 'STUCK_PENDING'
  | 'MISSING_IN_LEDGER'
  | 'LEDGER_WITHOUT_PAYMENT'
  | 'REFUND_MISSING_IN_LEDGER'
  | 'STUCK_REFUND'
  | 'GATEWAY_BALANCE';

export interface Mismatch {
  type: MismatchType;
  paymentId: number | null;
  refundId?: number;
  detail: string;
}

interface RunRow {
  id: number;
  run_date: string;
  status: string;
  payments_checked: number;
  mismatch_count: number;
  mismatches: Mismatch[];
  error: string | null;
  started_at: Date;
  finished_at: Date | null;
}

/** "2026-12-07" for the Dhaka calendar day that contains the instant. */
export function dhakaDate(instant: number): string {
  return new Date(instant + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** The hour of the day (0-23) in Dhaka at the instant. */
export function dhakaHour(instant: number): number {
  return new Date(instant + DHAKA_OFFSET_MS).getUTCHours();
}

/** How long a day that has failed this many times waits before it is checked again: 30 min, 1 h, 2 h ... 6 h. */
export function retryDelayMs(attempts: number): number {
  const n = Number.isFinite(attempts) && attempts >= 1 ? Math.floor(attempts) : 1;
  return Math.min(RETRY_BASE_MS * 2 ** Math.min(n - 1, 10), RETRY_CAP_MS);
}

export function toReconciliationView(row: RunRow) {
  return {
    id: row.id,
    date: row.run_date,
    status: row.status,
    paymentsChecked: row.payments_checked,
    mismatchCount: row.mismatch_count,
    mismatches: row.mismatches,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

/**
 * The nightly check of all payments (FR-PA-5, NFR-04): every payment of a Dhaka day (and any
 * still stuck) is compared with what the provider says and with the ledger, and the total in
 * GATEWAY_CLEARING with the payments minus the refunds. Mismatches are kept in
 * payment_reconciliations: they are the ops tickets, shown by GET /payments/reconciliations.
 *
 * The job looks every hour: from 02:00 Dhaka time it checks the day before, once (a run that
 * failed is tried again the next hour), so a day is not skipped when the API was down at 02:00.
 * One run per day: the row's unique date decides between two API instances.
 *
 * On a host that sleeps (Render's free plan) whole days can pass with no job running, so the
 * nightly check also takes every earlier day that has no DONE run, oldest first, up to
 * RECONCILE_CATCHUP_DAYS back (14 by default). It stops at the first run that fails, so the next
 * hour tries that day again before any later one. A day that keeps failing is tried again after
 * 30 minutes, then 1 h, 2 h ... at most every 6 h (attempts in its run row), so a broken check does
 * not repeat every payment lookup on each tick.
 */
@Injectable()
export class PaymentReconciliationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('PaymentReconciliation');
  private readonly job = new IntervalJob('PaymentReconciliation', HOUR_MS, () => this.nightly());

  private readonly catchUpDays: number;
  private readonly refundStuckMs: number;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    config: ConfigService,
  ) {
    this.catchUpDays = Number(config.get('RECONCILE_CATCHUP_DAYS', DEFAULT_CATCHUP_DAYS));
    this.refundStuckMs = Number(config.get('REFUND_STUCK_AFTER_HOURS', DEFAULT_REFUND_STUCK_HOURS)) * HOUR_MS;
  }

  onApplicationBootstrap(): void {
    this.job.start(5 * 60_000);
  }

  /**
   * Checks the Dhaka days without a DONE run, from the oldest within the catch-up window up to
   * yesterday, once it is past 02:00. Returns the runs this call made (none when all is done).
   */
  async nightly() {
    const now = Date.now();
    if (dhakaHour(now) < RUN_AT_DHAKA_HOUR) {
      return null;
    }
    const yesterday = dhakaDate(now - DAY_MS);
    const first = dhakaDate(now - this.catchUpDays * DAY_MS);
    const known: { day: string; status: string; attempts: number; last_attempt_at: Date }[] =
      await this.dataSource.query(
        `SELECT to_char(run_date, 'YYYY-MM-DD') AS day, status, attempts,
                coalesce(finished_at, started_at) AS last_attempt_at
           FROM payment_reconciliations
          WHERE status IN ('DONE', 'FAILED') AND run_date >= $1::date AND run_date <= $2::date`,
        [first, yesterday],
      );
    const isDone = new Set(known.filter((row) => row.status === 'DONE').map((row) => row.day));
    const failed = new Map(known.filter((row) => row.status === 'FAILED').map((row) => [row.day, row]));
    const runs: NonNullable<Awaited<ReturnType<PaymentReconciliationService['run']>>>[] = [];
    for (let at = Date.parse(`${first}T00:00:00Z`); ; at += DAY_MS) {
      const day = new Date(at).toISOString().slice(0, 10);
      if (day > yesterday) {
        break;
      }
      if (isDone.has(day)) {
        continue;
      }
      // A day that keeps failing waits (30 min, doubling up to 6 h) instead of re-running every check
      // on each hourly tick; later days wait behind it, as when a run fails.
      const earlier = failed.get(day);
      if (earlier && now < new Date(earlier.last_attempt_at).getTime() + retryDelayMs(earlier.attempts)) {
        break;
      }
      const result = await this.run(day, false);
      if (result) {
        runs.push(result);
        if (result.status === 'FAILED') {
          break;
        }
      }
    }
    return runs;
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  async list(limit = 30) {
    const rows: RunRow[] = await this.dataSource.query(
      `SELECT id, to_char(run_date, 'YYYY-MM-DD') AS run_date, status, payments_checked, mismatch_count,
              mismatches, error, started_at, finished_at
         FROM payment_reconciliations ORDER BY run_date DESC LIMIT $1`,
      [limit],
    );
    return rows.map(toReconciliationView);
  }

  /**
   * Checks one Dhaka day. The nightly job skips a day already checked (but tries again a FAILED
   * one, or one a crash left RUNNING for an hour); an admin's run (again) checks it afresh, unless
   * a check of that day is running now.
   */
  async run(day: string, again: boolean) {
    const claim = again
      ? `INSERT INTO payment_reconciliations (run_date) VALUES ($1::date)
         ON CONFLICT (run_date) DO UPDATE
            SET status = 'RUNNING', payments_checked = 0, mismatch_count = 0, mismatches = '[]', error = NULL,
                started_at = now(), finished_at = NULL, attempts = payment_reconciliations.attempts + 1
          WHERE payment_reconciliations.status <> 'RUNNING'
             OR payment_reconciliations.started_at < now() - interval '1 hour'
         RETURNING id`
      : `INSERT INTO payment_reconciliations (run_date) VALUES ($1::date)
         ON CONFLICT (run_date) DO UPDATE
            SET status = 'RUNNING', payments_checked = 0, mismatch_count = 0, mismatches = '[]', error = NULL,
                started_at = now(), finished_at = NULL, attempts = payment_reconciliations.attempts + 1
          WHERE payment_reconciliations.status = 'FAILED'
             OR (payment_reconciliations.status = 'RUNNING' AND payment_reconciliations.started_at < now() - interval '1 hour')
         RETURNING id`;
    const [claimed]: { id: number }[] = await this.dataSource.query(claim, [day]);
    if (!claimed) {
      if (again) {
        throw new ConflictException(`The payments of ${day} are being checked right now`);
      }
      return null;
    }
    try {
      const { checked, mismatches } = await this.check(day);
      await this.dataSource.query(
        `UPDATE payment_reconciliations
            SET status = 'DONE', payments_checked = $2, mismatch_count = $3, mismatches = $4::jsonb, finished_at = now()
          WHERE id = $1`,
        [claimed.id, checked, mismatches.length, JSON.stringify(mismatches)],
      );
      if (mismatches.length > 0) {
        this.logger.error(
          `Payment check of ${day}: ${mismatches.length} mismatch(es) in ${checked} payments (GET /payments/reconciliations)`,
        );
      }
    } catch (error) {
      this.logger.error(`Payment check of ${day} failed: ${(error as Error).message}`);
      await this.dataSource.query(
        `UPDATE payment_reconciliations SET status = 'FAILED', error = $2, finished_at = now() WHERE id = $1`,
        [claimed.id, (error as Error).message.slice(0, 500)],
      );
    }
    const [row]: RunRow[] = await this.dataSource.query(
      `SELECT id, to_char(run_date, 'YYYY-MM-DD') AS run_date, status, payments_checked, mismatch_count,
              mismatches, error, started_at, finished_at
         FROM payment_reconciliations WHERE id = $1`,
      [claimed.id],
    );
    return toReconciliationView(row);
  }

  private async check(day: string): Promise<{ checked: number; mismatches: Mismatch[] }> {
    // The day's payments in Dhaka time, and every payment still stuck from before.
    const intents: IntentRow[] = await this.dataSource.query(
      `SELECT * FROM payment_intents
        WHERE (created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Dhaka'
               AND created_at < ($1::date + 1)::timestamp AT TIME ZONE 'Asia/Dhaka')
           OR (status = 'PENDING' AND expires_at < now())
        ORDER BY id`,
      [day],
    );
    const refunds: RefundRow[] = intents.length
      ? await this.dataSource.query('SELECT * FROM payment_refunds WHERE payment_intent_id = ANY ($1) ORDER BY id', [
          intents.map((intent) => intent.id),
        ])
      : [];
    const keys = [
      ...intents.map((intent) => `payment:${intent.id}`),
      ...refunds.map((refund) => `refund-paid:${refund.id}`),
    ];
    const posted: { business_key: string; amount: number }[] = keys.length
      ? await this.dataSource.query(
          `SELECT t.business_key, sum(e.amount_paisa) FILTER (WHERE e.amount_paisa > 0)::bigint AS amount
             FROM ledger_transfers t JOIN ledger_entries e ON e.transfer_id = t.id
            WHERE t.business_key = ANY ($1)
            GROUP BY t.business_key`,
          [keys],
        )
      : [];
    const postedAmount = new Map(posted.map((row) => [row.business_key, Number(row.amount)]));

    const mismatches: Mismatch[] = [];
    for (const intent of intents) {
      mismatches.push(...(await this.checkPayment(intent, postedAmount)));
    }
    for (const refund of refunds) {
      const done = refund.status === 'SUCCEEDED';
      if (done && postedAmount.get(`refund-paid:${refund.id}`) !== Number(refund.amount_paisa)) {
        mismatches.push({
          type: 'REFUND_MISSING_IN_LEDGER',
          paymentId: refund.payment_intent_id,
          refundId: refund.id,
          detail: `Refund of Tk ${paisaToTk(refund.amount_paisa)} paid, but not recorded as paid in the ledger`,
        });
      }
      if (refund.status === 'PENDING' && Date.now() - new Date(refund.created_at).getTime() > this.refundStuckMs) {
        mismatches.push({
          type: 'STUCK_REFUND',
          paymentId: refund.payment_intent_id,
          refundId: refund.id,
          detail: `Refund still waiting for the provider after ${Math.round(this.refundStuckMs / HOUR_MS)} hours`,
        });
      }
    }
    mismatches.push(...(await this.checkGateway()));
    return { checked: intents.length, mismatches };
  }

  private async checkPayment(intent: IntentRow, postedAmount: Map<string, number>): Promise<Mismatch[]> {
    const found: Mismatch[] = [];
    const add = (type: MismatchType, detail: string) => found.push({ type, paymentId: intent.id, detail });
    const paidHere = intent.status === 'SUCCEEDED' || intent.status === 'REFUNDED';
    const amount = Number(intent.amount_paisa);

    if (intent.provider_ref) {
      let theirs: ProviderPayment | null = null;
      try {
        theirs = await this.provider.getStatus(intent.provider_ref);
      } catch (error) {
        add('PROVIDER_UNREACHABLE', `The provider did not answer: ${(error as Error).message}`);
      }
      if (theirs) {
        if (paidHere && theirs.status !== 'SUCCEEDED') {
          add('PAID_HERE_NOT_AT_PROVIDER', `We recorded ${intent.status}; the provider says ${theirs.status}`);
        }
        if (!paidHere && theirs.status === 'SUCCEEDED') {
          add('PAID_AT_PROVIDER_NOT_HERE', `The provider took Tk ${paisaToTk(theirs.amountPaisa ?? amount)}; we recorded ${intent.status}`);
        }
        if (paidHere && theirs.status === 'SUCCEEDED' && theirs.amountPaisa !== null && theirs.amountPaisa !== amount) {
          add('AMOUNT_DIFFERS', `We recorded Tk ${paisaToTk(amount)}; the provider says Tk ${paisaToTk(theirs.amountPaisa)}`);
        }
      }
    }
    if (intent.status === 'PENDING' && new Date(intent.expires_at) < new Date()) {
      add('STUCK_PENDING', 'Still PENDING after its time ran out (the sweep should have closed it)');
    }
    const inLedger = postedAmount.get(`payment:${intent.id}`);
    if (paidHere && inLedger !== amount) {
      add('MISSING_IN_LEDGER', `Paid Tk ${paisaToTk(amount)}, but the ledger has ${inLedger === undefined ? 'nothing' : `Tk ${paisaToTk(inLedger)}`}`);
    }
    if (!paidHere && inLedger !== undefined) {
      add('LEDGER_WITHOUT_PAYMENT', `The ledger has Tk ${paisaToTk(inLedger)} for a payment that is ${intent.status}`);
    }
    return found;
  }

  /** All payments taken minus all refunds paid must equal what GATEWAY_CLEARING holds. */
  private async checkGateway(): Promise<Mismatch[]> {
    const [row]: { expected: number; actual: number }[] = await this.dataSource.query(
      `SELECT (SELECT coalesce(sum(amount_paisa), 0) FROM payment_intents WHERE status IN ('SUCCEEDED', 'REFUNDED'))
            - (SELECT coalesce(sum(amount_paisa), 0) FROM payment_refunds WHERE status = 'SUCCEEDED') AS expected,
              (SELECT coalesce(sum(e.amount_paisa), 0)
                 FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
                WHERE a.kind = 'GATEWAY_CLEARING' AND a.owner_user_id IS NULL) AS actual`,
    );
    const expected = Number(row.expected);
    const actual = Number(row.actual);
    return expected === actual
      ? []
      : [
          {
            type: 'GATEWAY_BALANCE',
            paymentId: null,
            detail: `Payments minus refunds come to Tk ${paisaToTk(expected)}; GATEWAY_CLEARING holds Tk ${paisaToTk(actual)}`,
          },
        ];
  }
}
