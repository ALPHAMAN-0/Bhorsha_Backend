import { paisaToTk } from '../../common/money.js';
import { AccountKind } from './accounts.js';
import type {
  DriverPosition,
  EntryRow,
  RiderPosition,
  Settlement,
} from './ledger.service.js';

/**
 * Turns ledger and payment rows (paisa) into API answers (Tk), like trips/trip-views.ts.
 * Amounts are shown from the user's side: positive means in their favour.
 */

export interface EntryView {
  id: number;
  transferId: number;
  /** The money event: CASH_FARE, DIGITAL_FARE, CHANGE_TO_CREDIT, DUES_PAID... */
  kind: string;
  account: string;
  /** Positive: in the user's favour (they are owed more, or owe less). Negative: against them. */
  amountTk: number;
  ridePassengerId: number | null;
  paymentIntentId: number | null;
  memo: string | null;
  createdAt: Date;
}

/** An entry seen by the account's owner. Credits to a user's account are in their favour. */
export function toEntryView(row: EntryRow): EntryView {
  return {
    id: Number(row.id),
    transferId: Number(row.transfer_id),
    kind: row.kind,
    account: row.account,
    amountTk: paisaToTk(-row.amount_paisa),
    ridePassengerId: row.ride_passenger_id,
    paymentIntentId: row.payment_intent_id,
    memo: row.memo,
    createdAt: row.created_at,
  };
}

/** A page of entries fetched with limit + 1 rows: the extra row only says a next page exists. */
export function pageOfEntries(rows: EntryRow[], limit: number) {
  const entries = rows.slice(0, limit).map(toEntryView);
  return {
    entries,
    nextCursor: rows.length > limit ? entries[entries.length - 1].id : null,
  };
}

export function toDriverPositionView(position: DriverPosition) {
  return {
    duesTk: paisaToTk(position.duesPaisa),
    earningsTk: paisaToTk(position.earningsPaisa),
    /** Positive: the platform owes you. Negative: you owe the platform. */
    netTk: paisaToTk(position.netPaisa),
    duesLimitTk: paisaToTk(position.duesLimitPaisa),
    canGoOnline: position.canGoOnline,
  };
}

export function toRiderPositionView(position: RiderPosition) {
  return {
    creditTk: paisaToTk(position.creditPaisa),
    feesOwedTk: paisaToTk(position.feesOwedPaisa),
  };
}

export function toSettlementView(settlement: Settlement) {
  return {
    method: settlement.method,
    fareTk: paisaToTk(settlement.farePaisa),
    commissionTk: paisaToTk(settlement.commissionPaisa),
    creditUsedTk: paisaToTk(settlement.creditUsedPaisa),
    feesCollectedTk: paisaToTk(settlement.feesCollectedPaisa),
    cashToCollectTk: paisaToTk(settlement.cashToCollectPaisa),
  };
}

/** The driver's accounts and the rider's, for the entry lists. */
export const DRIVER_ACCOUNTS = [
  AccountKind.DRIVER_DUES,
  AccountKind.DRIVER_EARNINGS,
];
export const RIDER_ACCOUNTS = [
  AccountKind.RIDER_CREDIT,
  AccountKind.RIDER_DUES,
];
