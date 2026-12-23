import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { tkToPaisa } from '../../common/money.js';
import type { Tx } from '../../common/transaction.js';
import {
  type AccountRef,
  AccountKind,
  platform,
  TransferKind,
  USER_ACCOUNTS,
  userAccount,
} from './accounts.js';
import {
  assertBalanced,
  cashFareAcrossLegs,
  cancellationFee,
  changeToCredit,
  commissionOf,
  creditUsed,
  digitalFare,
  duesPaid,
  feesCollected,
  type Line,
  paymentReceived,
  refundFromShares,
  refundOwed,
  reversal,
  splitByWeights,
} from './postings.js';
import { RIDE_EARNINGS_SQL, type RideEarnings } from './ride-earnings.js';

/** Commission when a seat's pricing snapshot has none (seats booked before S11): 15%. */
export const DEFAULT_COMMISSION_BPS = 1500;
/** Above these net dues a driver can't go online until they settle (README §14). */
export const DEFAULT_DUES_LIMIT_TK = 2000;

export interface NewTransfer {
  kind: TransferKind;
  /** Names the money event, e.g. "fare:42". The same key twice records the event once. */
  businessKey: string;
  lines: Line[];
  ridePassengerId?: number | null;
  paymentIntentId?: number | null;
  memo?: string | null;
  createdBy?: number | null;
}

export interface PostedTransfer {
  transferId: string | null;
  /** False when a transfer with the same business key already existed: nothing was posted. */
  created: boolean;
}

/** A driver who drove part of a fare's trip, and how far (breakdown handover legs share a fare). */
export interface FareLeg {
  driverId: number;
  /** Metres driven with this passenger on board; only the ratio between legs matters. */
  weight: number;
}

export interface FareToSettle {
  passengerId: number;
  riderId: number;
  farePaisa: number;
  commissionBps: number;
  /** In driving order: the last driver is the one who dropped the passenger off and collects cash. */
  legs: FareLeg[];
}

/** How a fare was settled at drop-off, in paisa; trips shows it in Tk. */
export interface Settlement {
  /** BKASH: paid before drop-off; CASH: the driver collects it; both when a payment covered part. */
  method: 'CASH' | 'BKASH' | 'BKASH_AND_CASH';
  farePaisa: number;
  commissionPaisa: number;
  /** The part of the fare paid through bKash before the drop-off. */
  paidByBkashPaisa: number;
  /** Ride credit (change from earlier rides) that paid part of a cash fare. */
  creditUsedPaisa: number;
  /** Unpaid cancellation fees the driver collected with this fare. */
  feesCollectedPaisa: number;
  /** What the driver takes from the rider in cash now (0 when paid by bKash). */
  cashToCollectPaisa: number;
  /** Paid by bKash beyond the fare (the fare came down after the payment): refunded after the drop-off. */
  overpaidPaisa: number;
}

/** What paid a finished seat besides cash, read back from the ledger. */
export interface SeatPayment {
  paidByBkashPaisa: number;
  creditUsedPaisa: number;
  feesCollectedPaisa: number;
}

export interface DriverPosition {
  /** What the driver owes the platform (commission on cash fares, fees collected). */
  duesPaisa: number;
  /** What the platform owes the driver (digital fares, fees, jam protection). */
  earningsPaisa: number;
  /** earnings - dues: positive when the platform owes the driver, negative when the driver owes. */
  netPaisa: number;
  duesLimitPaisa: number;
  /** False when the driver owes more than the limit: settle first (README §14). */
  canGoOnline: boolean;
}

export interface RiderPosition {
  /** Ride credit from change a driver couldn't give. Used automatically on the next cash fare. */
  creditPaisa: number;
  /** Unpaid cancellation fees. Collected with the next cash fare. */
  feesOwedPaisa: number;
}

export interface EntryRow {
  id: number;
  transfer_id: string;
  account: AccountKind;
  owner_user_id: number | null;
  amount_paisa: number;
  kind: TransferKind;
  ride_passenger_id: number | null;
  payment_intent_id: number | null;
  memo: string | null;
  created_at: Date;
}

/** Every transfer moves money from one account to another, so its positive lines add up to the amount. */
const SEAT_PAYMENTS_SQL = `
SELECT t.ride_passenger_id AS "passengerId", t.kind,
       sum(e.amount_paisa) FILTER (WHERE e.amount_paisa > 0)::bigint AS "amountPaisa"
  FROM ledger_transfers t
  JOIN ledger_entries e ON e.transfer_id = t.id
 WHERE t.ride_passenger_id = ANY($1::int[]) AND t.kind IN ('DIGITAL_FARE', 'CREDIT_USED', 'FEES_COLLECTED')
 GROUP BY t.ride_passenger_id, t.kind`;

const ENSURE_ACCOUNT_SQL = `
INSERT INTO ledger_accounts (kind, owner_user_id)
VALUES ($1, $2)
ON CONFLICT ON CONSTRAINT uq_ledger_accounts_kind_owner DO NOTHING`;

/**
 * "kind = $1 AND owner_user_id = $2", or "... IS NULL" for a platform account: unlike
 * IS NOT DISTINCT FROM, both can use the (kind, owner_user_id) unique index.
 */
function accountMatch(
  ref: AccountRef,
  alias = '',
): { where: string; params: unknown[] } {
  return ref.ownerUserId === null
    ? {
        where: `${alias}kind = $1 AND ${alias}owner_user_id IS NULL`,
        params: [ref.kind],
      }
    : {
        where: `${alias}kind = $1 AND ${alias}owner_user_id = $2`,
        params: [ref.kind, ref.ownerUserId],
      };
}

/**
 * A user's newest entries in some of their accounts: the newest of each account first (one index
 * range each, ix_ledger_entries_account), then merged. It never sorts the user's whole history.
 */
const ENTRIES_SQL = `
SELECT x.id, x.transfer_id, a.kind AS account, a.owner_user_id, x.amount_paisa,
       t.kind, t.ride_passenger_id, t.payment_intent_id, t.memo, x.created_at
  FROM ledger_accounts a
 CROSS JOIN LATERAL (
       SELECT e.id, e.transfer_id, e.amount_paisa, e.created_at
         FROM ledger_entries e
        WHERE e.account_id = a.id AND ($3::bigint IS NULL OR e.id < $3)
        ORDER BY e.id DESC
        LIMIT $4) x
  JOIN ledger_transfers t ON t.id = x.transfer_id
 WHERE a.kind = ANY ($2::ledger_account_kind[]) AND a.owner_user_id = $1
 ORDER BY x.id DESC
 LIMIT $4`;

/**
 * The only code that writes ledger_entries (README §8 boundary rule 3: only ledger moves money).
 * Other modules call it with their own transaction (Tx from common/transaction.ts), so a fare is
 * recorded in the same transaction as the passenger's drop-off (README §14).
 *
 * Rules:
 * - A transfer's lines must sum to zero; it is refused otherwise (the database checks again at commit).
 * - Entries are never updated or deleted. A mistake is fixed with a reversing transfer.
 * - A balance is SUM(amount_paisa), computed when read. There is no balance column.
 * - Amounts are whole paisa. Tk only at the API edge (common/money.ts).
 * - Lock order: callers lock their own rows (rides, ride_passengers) first; the ledger locks
 *   account rows after them.
 */
@Injectable()
export class LedgerService {
  readonly defaultCommissionBps: number;
  readonly duesLimitPaisa: number;
  readonly changeAsCredit: boolean;
  readonly maxChangePaisa: number;
  /** Account ids never change once made: platform accounts are cached. */
  private readonly platformIds = new Map<AccountKind, number>();

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService,
  ) {
    this.defaultCommissionBps = Number(
      config.get('COMMISSION_BPS', DEFAULT_COMMISSION_BPS),
    );
    this.duesLimitPaisa = tkToPaisa(
      Number(config.get('DRIVER_DUES_LIMIT_TK', DEFAULT_DUES_LIMIT_TK)),
    );
    this.changeAsCredit =
      config.get<string>('CHANGE_AS_CREDIT', 'true') !== 'false';
    this.maxChangePaisa = tkToPaisa(Number(config.get('MAX_CHANGE_TK', 1000)));
  }

  /**
   * Records one transfer in the caller's transaction. A business key seen before records
   * nothing and returns created: false, so retries and races never post an event twice.
   */
  async post(tx: Tx, transfer: NewTransfer): Promise<PostedTransfer> {
    const lines = mergeLines(transfer.lines);
    if (lines.length === 0) {
      return { transferId: null, created: false }; // nothing to record (e.g. a 0% commission)
    }
    assertBalanced(lines);
    const inserted = await tx.one<{ id: string }>(
      `INSERT INTO ledger_transfers (kind, business_key, ride_passenger_id, payment_intent_id, memo, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (business_key) DO NOTHING
       RETURNING id`,
      [
        transfer.kind,
        transfer.businessKey,
        transfer.ridePassengerId ?? null,
        transfer.paymentIntentId ?? null,
        transfer.memo ?? null,
        transfer.createdBy ?? null,
      ],
    );
    if (!inserted) {
      return { transferId: null, created: false };
    }
    for (const line of lines) {
      const accountId = await this.accountId(tx, line.account);
      await tx.rows(
        'INSERT INTO ledger_entries (transfer_id, account_id, amount_paisa) VALUES ($1, $2, $3)',
        [inserted.id, accountId, line.amountPaisa],
      );
    }
    return { transferId: inserted.id, created: true };
  }

  /** Has an event with this business key been recorded? */
  async posted(businessKey: string, tx?: Tx): Promise<boolean> {
    const sql = 'SELECT 1 FROM ledger_transfers WHERE business_key = $1';
    const rows = tx
      ? await tx.rows(sql, [businessKey])
      : await this.dataSource.query(sql, [businessKey]);
    return rows.length > 0;
  }

  /**
   * The signed balance of an account (debit +, credit -), in paisa: the sum of its entries, one
   * index range. At course scale that is fast enough without balance snapshots.
   */
  async balanceOf(ref: AccountRef, tx?: Tx): Promise<number> {
    const { where, params } = accountMatch(ref, 'a.');
    const sql = `SELECT coalesce(sum(e.amount_paisa), 0)::bigint AS balance
                   FROM ledger_accounts a JOIN ledger_entries e ON e.account_id = a.id
                  WHERE ${where}`;
    const [row]: { balance: number | string }[] = tx
      ? await tx.rows(sql, params)
      : await this.dataSource.query(sql, params);
    return Number(row?.balance ?? 0);
  }

  /** Makes sure the account exists and locks its row until the transaction ends. */
  async lockAccount(tx: Tx, ref: AccountRef): Promise<void> {
    await tx.rows(ENSURE_ACCOUNT_SQL, [ref.kind, ref.ownerUserId]);
    const { where, params } = accountMatch(ref);
    await tx.rows(
      `SELECT id FROM ledger_accounts WHERE ${where} FOR UPDATE`,
      params,
    );
  }

  /**
   * Settles a passenger's fare at drop-off, in the drop-off's transaction (README §14).
   *
   * - Paid by bKash before the drop-off: the held fare is shared out (DIGITAL_FARE): the
   *   commission to the platform, the rest to the driver's earnings.
   * - Not paid (or only partly): the driver collects the rest in cash and owes its commission
   *   (CASH_FARE); ride credit pays part of the cash, and unpaid fees are collected with it.
   *
   * Across a breakdown handover, the driver share is split by distance; the last driver collects.
   */
  async settleFare(tx: Tx, fare: FareToSettle): Promise<Settlement> {
    if (fare.legs.length === 0) {
      throw new Error(`Fare of passenger ${fare.passengerId} has no driver`);
    }
    const collector = fare.legs[fare.legs.length - 1].driverId;
    const weights = fare.legs.map((leg) => leg.weight);

    // The seat's bKash payment, locked: a confirm or refund running now waits for this drop-off.
    const intent = await tx.one<{ id: number; status: string; amount_paisa: number; refunded_paisa: number }>(
      `SELECT id, status, amount_paisa, refunded_paisa FROM payment_intents
        WHERE ride_passenger_id = $1 AND purpose = 'RIDE_FARE' AND status IN ('PENDING', 'SUCCEEDED')
          FOR UPDATE`,
      [fare.passengerId],
    );
    if (intent) {
      // Settled now, whatever pays it: a payment that goes through later is refunded. Marked on the
      // payment itself, as a cash fare with no commission posts nothing to the ledger.
      await tx.rows('UPDATE payment_intents SET settled_at = now() WHERE id = $1 AND settled_at IS NULL', [intent.id]);
    }
    const held = intent?.status === 'SUCCEEDED' ? Number(intent.amount_paisa) - Number(intent.refunded_paisa) : 0;
    const paidByBkashPaisa = Math.min(Math.max(held, 0), fare.farePaisa);
    const cashPaisa = fare.farePaisa - paidByBkashPaisa;
    let commissionPaisa = 0;

    if (paidByBkashPaisa > 0) {
      const commission = commissionOf(paidByBkashPaisa, fare.commissionBps);
      const shares = splitByWeights(paidByBkashPaisa - commission, weights);
      await this.post(tx, {
        kind: TransferKind.DIGITAL_FARE,
        businessKey: `fare-paid:${fare.passengerId}`,
        ridePassengerId: fare.passengerId,
        paymentIntentId: intent!.id,
        createdBy: collector,
        lines: digitalFare(
          commission,
          fare.legs.map((leg, i) => ({ driverId: leg.driverId, amountPaisa: shares[i] })),
        ),
      });
      commissionPaisa += commission;
    }

    let creditUsedPaisa = 0;
    let feesCollectedPaisa = 0;
    if (cashPaisa > 0) {
      const commission = commissionOf(cashPaisa, fare.commissionBps);
      const shares = splitByWeights(cashPaisa - commission, weights);
      const earlier = fare.legs
        .slice(0, -1)
        .map((leg, i) => ({ driverId: leg.driverId, amountPaisa: shares[i] }))
        .filter((share) => share.amountPaisa > 0 && share.driverId !== collector);
      await this.post(tx, {
        kind: TransferKind.CASH_FARE,
        businessKey: `fare:${fare.passengerId}`,
        ridePassengerId: fare.passengerId,
        createdBy: collector, // the driver who dropped the passenger off and took the cash
        lines: cashFareAcrossLegs(collector, commission, earlier),
      });
      commissionPaisa += commission;

      // The rider's own balances: credit pays part of the cash, unpaid fees are added to it.
      const position = await this.lockedRiderPosition(tx, fare.riderId);
      creditUsedPaisa = this.changeAsCredit ? Math.min(position.creditPaisa, cashPaisa) : 0;
      if (creditUsedPaisa > 0) {
        await this.post(tx, {
          kind: TransferKind.CREDIT_USED,
          businessKey: `credit-used:${fare.passengerId}`,
          ridePassengerId: fare.passengerId,
          createdBy: collector,
          lines: creditUsed(fare.riderId, collector, creditUsedPaisa),
        });
      }
      feesCollectedPaisa = position.feesOwedPaisa;
      if (feesCollectedPaisa > 0) {
        await this.post(tx, {
          kind: TransferKind.FEES_COLLECTED,
          businessKey: `fees-collected:${fare.passengerId}`,
          ridePassengerId: fare.passengerId,
          createdBy: collector,
          lines: feesCollected(fare.riderId, collector, feesCollectedPaisa),
        });
      }
    }
    return {
      method: cashPaisa === 0 ? 'BKASH' : paidByBkashPaisa === 0 ? 'CASH' : 'BKASH_AND_CASH',
      farePaisa: fare.farePaisa,
      commissionPaisa,
      paidByBkashPaisa,
      creditUsedPaisa,
      feesCollectedPaisa,
      cashToCollectPaisa: cashPaisa - creditUsedPaisa + feesCollectedPaisa,
      overpaidPaisa: Math.max(held - paidByBkashPaisa, 0),
    };
  }

  /**
   * A cancellation fee for the driver, in the cancel's transaction (README §11, §14). What the
   * seat's bKash payment still holds pays first (FARES_HELD -> DRIVER_EARNINGS, business key
   * cancel-fee:<seat>) and the payment is marked settled, so what is left of it is refunded; any
   * rest, or the whole fee for a cash seat, is the rider's unpaid dues (RIDER_DUES ->
   * DRIVER_EARNINGS) that the next cash fare collects. One fee per seat, whatever the retries.
   */
  async postCancellationFee(
    tx: Tx,
    fee: { passengerId: number; riderId: number; driverId: number; feePaisa: number },
  ): Promise<{ created: boolean; fromHeldPaisa: number; fromDuesPaisa: number }> {
    const intent = await tx.one<{ id: number }>(
      `SELECT id FROM payment_intents
        WHERE ride_passenger_id = $1 AND purpose = 'RIDE_FARE' AND status = 'SUCCEEDED'
          FOR UPDATE`,
      [fee.passengerId],
    );
    const held = intent ? Math.max(await this.heldFor(tx, intent.id), 0) : 0;
    const fromHeldPaisa = Math.min(fee.feePaisa, held);
    const fromDuesPaisa = fee.feePaisa - fromHeldPaisa;
    const memo = 'Cancellation fee: the rider cancelled after the free window';
    let created = false;
    if (fromHeldPaisa > 0) {
      const posted = await this.post(tx, {
        kind: TransferKind.CANCELLATION_FEE,
        businessKey: `cancel-fee:${fee.passengerId}`,
        ridePassengerId: fee.passengerId,
        paymentIntentId: intent!.id,
        createdBy: fee.riderId,
        memo,
        lines: cancellationFee(fee.riderId, fee.driverId, fromHeldPaisa, true),
      });
      created = posted.created;
      // Settled: the check that refunds closed seats leaves it to the sweep and refundSoon.
      await tx.rows('UPDATE payment_intents SET settled_at = now() WHERE id = $1 AND settled_at IS NULL', [intent!.id]);
    }
    if (fromDuesPaisa > 0) {
      await this.lockAccount(tx, userAccount(AccountKind.RIDER_DUES, fee.riderId));
      const posted = await this.post(tx, {
        kind: TransferKind.CANCELLATION_FEE,
        businessKey: fromHeldPaisa > 0 ? `cancel-fee-rest:${fee.passengerId}` : `cancel-fee:${fee.passengerId}`,
        ridePassengerId: fee.passengerId,
        createdBy: fee.riderId,
        memo,
        lines: cancellationFee(fee.riderId, fee.driverId, fromDuesPaisa, false),
      });
      created = created || posted.created;
    }
    return { created, fromHeldPaisa, fromDuesPaisa };
  }

  /** A provider confirmed a payment: the fare is now held, or the driver owes that much less. */
  async recordPayment(
    tx: Tx,
    intent: { id: number; purpose: string; payerUserId: number; ridePassengerId: number | null; amountPaisa: number },
  ): Promise<PostedTransfer> {
    const fare = intent.purpose === 'RIDE_FARE';
    return this.post(tx, {
      kind: fare ? TransferKind.PAYMENT_RECEIVED : TransferKind.DUES_PAID,
      businessKey: `payment:${intent.id}`,
      paymentIntentId: intent.id,
      ridePassengerId: intent.ridePassengerId,
      createdBy: intent.payerUserId,
      lines: fare
        ? paymentReceived(platform(AccountKind.FARES_HELD), intent.amountPaisa)
        : duesPaid(intent.payerUserId, intent.amountPaisa),
    });
  }

  /**
   * What a seat's payment still holds in FARES_HELD: the payment, less what a drop-off shared
   * out and what refunds took from it. All of it, before the drop-off; any part of the payment
   * above the fare, after it.
   */
  async heldFor(tx: Tx, paymentIntentId: number): Promise<number> {
    const held = await this.accountId(tx, platform(AccountKind.FARES_HELD));
    const row = await tx.one<{ sum: number }>(
      `SELECT coalesce(sum(e.amount_paisa), 0) AS sum
         FROM ledger_transfers t
         JOIN ledger_entries e ON e.transfer_id = t.id
        WHERE t.payment_intent_id = $1 AND e.account_id = $2`,
      [paymentIntentId, held],
    );
    return 0 - Number(row?.sum ?? 0);
  }

  /**
   * Where a refund comes from. A driver's dues payment: they owe it again. A seat's payment:
   * what it still holds in FARES_HELD first, then the commission and the drivers' earnings of the
   * fare it paid, in the fare's own proportions. The amount waits in REFUNDS_PAYABLE until the
   * provider pays it out. The caller holds the payment's row lock (FOR UPDATE).
   */
  async refundOwedLines(
    tx: Tx,
    intent: { id: number; purpose: string; payerUserId: number; ridePassengerId: number | null },
    amountPaisa: number,
  ): Promise<Line[]> {
    if (intent.purpose === 'DRIVER_DUES') {
      return refundOwed([{ account: userAccount(AccountKind.DRIVER_DUES, intent.payerUserId), amountPaisa }]);
    }
    const fromHeld = Math.min(amountPaisa, Math.max(await this.heldFor(tx, intent.id), 0));
    const fromShares = amountPaisa - fromHeld;
    const debits: Line[] = fromHeld > 0 ? [{ account: platform(AccountKind.FARES_HELD), amountPaisa: fromHeld }] : [];
    if (fromShares > 0) {
      const shares = (await this.linesOf(tx, `fare-paid:${intent.ridePassengerId}`))
        .filter((line) => line.amountPaisa < 0)
        .map((line) => ({ account: line.account, amountPaisa: 0 - line.amountPaisa }));
      if (shares.length === 0) {
        throw new Error(`Payment ${intent.id} holds less than the refund of ${amountPaisa} paisa`);
      }
      debits.push(...refundFromShares(fromShares, shares));
    }
    return refundOwed(debits);
  }

  /** The lines of a transfer, in the order they were written; none if it doesn't exist. */
  async linesOf(tx: Tx, businessKey: string): Promise<Line[]> {
    const rows = await tx.rows<{ kind: AccountKind; owner_user_id: number | null; amount_paisa: number }>(
      `SELECT a.kind, a.owner_user_id, e.amount_paisa
         FROM ledger_transfers t
         JOIN ledger_entries e ON e.transfer_id = t.id
         JOIN ledger_accounts a ON a.id = e.account_id
        WHERE t.business_key = $1
        ORDER BY e.id`,
      [businessKey],
    );
    return rows.map((row) => ({
      account: { kind: row.kind, ownerUserId: row.owner_user_id },
      amountPaisa: Number(row.amount_paisa),
    }));
  }

  /** Undoes a transfer with one that has the opposite lines (entries are never changed). */
  async reverse(
    tx: Tx,
    input: { originalKey: string; businessKey: string; memo: string; paymentIntentId?: number | null; createdBy?: number | null },
  ): Promise<PostedTransfer> {
    return this.post(tx, {
      kind: TransferKind.REVERSAL,
      businessKey: input.businessKey,
      paymentIntentId: input.paymentIntentId ?? null,
      createdBy: input.createdBy ?? null,
      memo: input.memo,
      lines: reversal(await this.linesOf(tx, input.originalKey)),
    });
  }

  /**
   * The driver couldn't give the rider change after a cash fare (README §14, FR-PA-2): the
   * change becomes the rider's ride credit, and the driver owes it. Once per seat.
   */
  async recordChange(
    tx: Tx,
    change: {
      passengerId: number;
      riderId: number;
      driverId: number;
      amountPaisa: number;
      createdBy: number;
    },
  ): Promise<PostedTransfer> {
    return this.post(tx, {
      kind: TransferKind.CHANGE_TO_CREDIT,
      businessKey: `change:${change.passengerId}`,
      ridePassengerId: change.passengerId,
      createdBy: change.createdBy,
      memo: 'Change the driver could not give, kept as ride credit',
      lines: changeToCredit(
        change.driverId,
        change.riderId,
        change.amountPaisa,
      ),
    });
  }

  /**
   * How a seat's fare was settled at drop-off: the cash part (CASH_FARE, created_by = the driver
   * who collected it) and the bKash part (DIGITAL_FARE). A cash fare at 0% commission posts no
   * lines, so no transfer at all means cash too.
   */
  async fareSettlement(
    tx: Tx,
    passengerId: number,
  ): Promise<{ cash: boolean; bkash: boolean; collectedBy: number | null }> {
    const rows = await tx.rows<{ kind: TransferKind; created_by: number | null }>(
      'SELECT kind, created_by FROM ledger_transfers WHERE business_key = ANY ($1)',
      [[`fare:${passengerId}`, `fare-paid:${passengerId}`]],
    );
    const cash = rows.find((row) => row.kind === TransferKind.CASH_FARE);
    const bkash = rows.find((row) => row.kind === TransferKind.DIGITAL_FARE);
    return {
      cash: Boolean(cash),
      bkash: Boolean(bkash),
      collectedBy: cash?.created_by ?? bkash?.created_by ?? null,
    };
  }

  /** The change already recorded for a seat, in paisa, or null if none was. */
  async changeRecorded(tx: Tx, passengerId: number): Promise<number | null> {
    const row = await tx.one<{ amount: number }>(
      `SELECT e.amount_paisa AS amount
         FROM ledger_transfers t
         JOIN ledger_entries e ON e.transfer_id = t.id
         JOIN ledger_accounts a ON a.id = e.account_id AND a.kind = 'DRIVER_DUES'
        WHERE t.business_key = $1`,
      [`change:${passengerId}`],
    );
    return row ? Number(row.amount) : null;
  }

  /**
   * What paid these finished seats besides cash. The answer to a drop-off can get lost on the way, so
   * the driver and the rider read the same amounts again here. A seat without a transfer was paid
   * in cash alone.
   */
  async seatPayments(passengerIds: number[]): Promise<Map<number, SeatPayment>> {
    const payments = new Map<number, SeatPayment>(
      passengerIds.map((id) => [id, { paidByBkashPaisa: 0, creditUsedPaisa: 0, feesCollectedPaisa: 0 }]),
    );
    if (passengerIds.length === 0) {
      return payments;
    }
    const rows: { passengerId: number; kind: TransferKind; amountPaisa: number }[] =
      await this.dataSource.query(SEAT_PAYMENTS_SQL, [passengerIds]);
    for (const { passengerId, kind, amountPaisa } of rows) {
      const payment = payments.get(passengerId)!;
      if (kind === TransferKind.DIGITAL_FARE) {
        payment.paidByBkashPaisa = Number(amountPaisa);
      } else if (kind === TransferKind.CREDIT_USED) {
        payment.creditUsedPaisa = Number(amountPaisa);
      } else {
        payment.feesCollectedPaisa = Number(amountPaisa);
      }
    }
    return payments;
  }

  async driverPosition(driverId: number, tx?: Tx): Promise<DriverPosition> {
    const dues = await this.balanceOf(
      userAccount(AccountKind.DRIVER_DUES, driverId),
      tx,
    );
    const earnings =
      0 -
      (await this.balanceOf(
        userAccount(AccountKind.DRIVER_EARNINGS, driverId),
        tx,
      )); // 0 - x: never -0
    const net = earnings - dues;
    return {
      duesPaisa: dues,
      earningsPaisa: earnings,
      netPaisa: net,
      duesLimitPaisa: this.duesLimitPaisa,
      canGoOnline: 0 - net <= this.duesLimitPaisa,
    };
  }

  /**
   * Cancellation fees and cash fares of a driver's rides in a period (from inclusive, to
   * exclusive; null is unbounded). Read from the ride rows, not from entries (see ride-earnings.ts).
   */
  async rideEarnings(driverId: number, from: Date | null, to: Date | null): Promise<RideEarnings> {
    const [row]: Record<keyof RideEarnings, number | string>[] = await this.dataSource.query(RIDE_EARNINGS_SQL, [
      driverId,
      from,
      to,
      this.defaultCommissionBps,
    ]);
    return {
      cancellationFeesPaisa: Number(row.cancellationFeesPaisa),
      cancellationFeeCount: Number(row.cancellationFeeCount),
      cashFaresPaisa: Number(row.cashFaresPaisa),
      cashRideCount: Number(row.cashRideCount),
      cashCommissionPaisa: Number(row.cashCommissionPaisa),
      jamProtectionPaisa: Number(row.jamProtectionPaisa),
    };
  }

  async riderPosition(riderId: number, tx?: Tx): Promise<RiderPosition> {
    return {
      creditPaisa:
        0 -
        (await this.balanceOf(
          userAccount(AccountKind.RIDER_CREDIT, riderId),
          tx,
        )),
      feesOwedPaisa: await this.balanceOf(
        userAccount(AccountKind.RIDER_DUES, riderId),
        tx,
      ),
    };
  }

  /** A user's entries in the given accounts, newest first (cursor = the last entry id seen). */
  async entriesOf(
    ownerUserId: number,
    kinds: AccountKind[],
    cursor: number | null,
    limit: number,
  ): Promise<EntryRow[]> {
    const kindsOk = kinds.filter((kind) => USER_ACCOUNTS.includes(kind));
    const rows: EntryRow[] = await this.dataSource.query(ENTRIES_SQL, [
      ownerUserId,
      kindsOk,
      cursor,
      limit,
    ]);
    return rows.map((row) => ({
      ...row,
      amount_paisa: Number(row.amount_paisa),
    }));
  }

  private async lockedRiderPosition(
    tx: Tx,
    riderId: number,
  ): Promise<RiderPosition> {
    await this.lockAccount(tx, userAccount(AccountKind.RIDER_CREDIT, riderId));
    await this.lockAccount(tx, userAccount(AccountKind.RIDER_DUES, riderId));
    return this.riderPosition(riderId, tx);
  }

  private async accountId(tx: Tx, ref: AccountRef): Promise<number> {
    const cached =
      ref.ownerUserId === null ? this.platformIds.get(ref.kind) : undefined;
    if (cached !== undefined) {
      return cached;
    }
    const { where, params } = accountMatch(ref);
    const idSql = `SELECT id FROM ledger_accounts WHERE ${where}`;
    let row = await tx.one<{ id: number }>(idSql, params);
    if (!row) {
      await tx.rows(ENSURE_ACCOUNT_SQL, [ref.kind, ref.ownerUserId]);
      row = await tx.one<{ id: number }>(idSql, params);
    }
    if (!row) {
      throw new Error(
        `Ledger account ${ref.kind}/${ref.ownerUserId} could not be created`,
      );
    }
    if (ref.ownerUserId === null) {
      this.platformIds.set(ref.kind, row.id);
    }
    return row.id;
  }
}

/** Adds up lines on the same account, and drops lines that come to zero. */
export function mergeLines(lines: Line[]): Line[] {
  const byAccount = new Map<string, Line>();
  for (const line of lines) {
    const key = `${line.account.kind}:${line.account.ownerUserId ?? ''}`;
    const existing = byAccount.get(key);
    if (existing) {
      existing.amountPaisa += line.amountPaisa;
    } else {
      byAccount.set(key, {
        account: line.account,
        amountPaisa: line.amountPaisa,
      });
    }
  }
  return [...byAccount.values()].filter((line) => line.amountPaisa !== 0);
}
