import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { tkToPaisa } from '../../common/money.js';
import type { Tx } from '../../common/transaction.js';
import {
  type AccountRef,
  AccountKind,
  TransferKind,
  USER_ACCOUNTS,
  userAccount,
} from './accounts.js';
import {
  assertBalanced,
  cashFareAcrossLegs,
  changeToCredit,
  commissionOf,
  creditUsed,
  feesCollected,
  type Line,
  splitByWeights,
} from './postings.js';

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
  method: 'CASH' | 'BKASH';
  farePaisa: number;
  commissionPaisa: number;
  /** Ride credit (change from earlier rides) that paid part of a cash fare. */
  creditUsedPaisa: number;
  /** Unpaid cancellation fees the driver collected with this fare. */
  feesCollectedPaisa: number;
  /** What the driver takes from the rider in cash now (0 when paid by bKash). */
  cashToCollectPaisa: number;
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
   * Settles a passenger's fare at drop-off, in the drop-off's transaction. A cash fare records
   * the commission the driver now owes; ride credit and unpaid fees adjust what the driver
   * collects in cash. Across a breakdown handover, the driver share is split by distance.
   */
  async settleFare(tx: Tx, fare: FareToSettle): Promise<Settlement> {
    if (fare.legs.length === 0) {
      throw new Error(`Fare of passenger ${fare.passengerId} has no driver`);
    }
    const commission = commissionOf(fare.farePaisa, fare.commissionBps);
    const shares = splitByWeights(
      fare.farePaisa - commission,
      fare.legs.map((leg) => leg.weight),
    );
    const collector = fare.legs[fare.legs.length - 1].driverId;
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

    // The rider's own balances: credit pays part of the fare, unpaid fees are added to it.
    const position = await this.lockedRiderPosition(tx, fare.riderId);
    const creditUsedPaisa = this.changeAsCredit
      ? Math.min(position.creditPaisa, fare.farePaisa)
      : 0;
    if (creditUsedPaisa > 0) {
      await this.post(tx, {
        kind: TransferKind.CREDIT_USED,
        businessKey: `credit-used:${fare.passengerId}`,
        ridePassengerId: fare.passengerId,
        createdBy: collector,
        lines: creditUsed(fare.riderId, collector, creditUsedPaisa),
      });
    }
    const feesCollectedPaisa = position.feesOwedPaisa;
    if (feesCollectedPaisa > 0) {
      await this.post(tx, {
        kind: TransferKind.FEES_COLLECTED,
        businessKey: `fees-collected:${fare.passengerId}`,
        ridePassengerId: fare.passengerId,
        createdBy: collector,
        lines: feesCollected(fare.riderId, collector, feesCollectedPaisa),
      });
    }
    return {
      method: 'CASH',
      farePaisa: fare.farePaisa,
      commissionPaisa: commission,
      creditUsedPaisa,
      feesCollectedPaisa,
      cashToCollectPaisa: fare.farePaisa - creditUsedPaisa + feesCollectedPaisa,
    };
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
   * How a seat's fare was settled at drop-off, and which driver collected it (the transfer's
   * created_by). null when no transfer was posted: a cash fare at 0% commission has no lines.
   */
  async fareSettlement(
    tx: Tx,
    passengerId: number,
  ): Promise<{ kind: TransferKind; collectedBy: number | null } | null> {
    const row = await tx.one<{ kind: TransferKind; created_by: number | null }>(
      'SELECT kind, created_by FROM ledger_transfers WHERE business_key = $1',
      [`fare:${passengerId}`],
    );
    return row ? { kind: row.kind, collectedBy: row.created_by } : null;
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
