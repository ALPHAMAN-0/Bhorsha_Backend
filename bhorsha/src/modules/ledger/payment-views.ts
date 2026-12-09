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
    paidByBkashTk: paisaToTk(settlement.paidByBkashPaisa),
    creditUsedTk: paisaToTk(settlement.creditUsedPaisa),
    feesCollectedTk: paisaToTk(settlement.feesCollectedPaisa),
    cashToCollectTk: paisaToTk(settlement.cashToCollectPaisa),
    overpaidTk: paisaToTk(settlement.overpaidPaisa),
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

/** A payment_intents row as raw SQL returns it (parseInt8 is on: bigint is a number). */
export interface IntentRow {
  id: number;
  purpose: string;
  payer_user_id: number;
  ride_passenger_id: number | null;
  amount_paisa: number;
  refunded_paisa: number;
  provider: string;
  provider_ref: string | null;
  provider_trx_id: string | null;
  checkout_url: string | null;
  status: string;
  failure_reason: string | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
  settled_at: Date | null;
}

/** A payment_refunds row as raw SQL returns it. */
export interface RefundRow {
  id: number;
  payment_intent_id: number;
  amount_paisa: number;
  reason: string;
  case_id: number | null;
  after_settlement: boolean;
  status: string;
  provider_refund_ref: string | null;
  failure_reason: string | null;
  requested_by: number | null;
  created_at: Date;
  completed_at: Date | null;
}

export function toRefundView(row: RefundRow) {
  return {
    id: row.id,
    paymentId: row.payment_intent_id,
    amountTk: paisaToTk(row.amount_paisa),
    reason: row.reason,
    caseId: row.case_id,
    status: row.status,
    /** The fare had already been shared out: the commission and the driver give it back. */
    afterSettlement: row.after_settlement,
    providerRefundRef: row.provider_refund_ref,
    failureReason: row.failure_reason,
    requestedBy: row.requested_by,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

export type RefundView = ReturnType<typeof toRefundView>;

export function toPaymentView(row: IntentRow, refunds: RefundRow[] = []) {
  return {
    id: row.id,
    purpose: row.purpose,
    status: row.status,
    amountTk: paisaToTk(row.amount_paisa),
    refundedTk: paisaToTk(row.refunded_paisa),
    provider: row.provider,
    /** Where to send the payer to pay; only while the payment is PENDING. */
    checkoutUrl: row.status === 'PENDING' ? row.checkout_url : null,
    providerRef: row.provider_ref,
    providerTrxId: row.provider_trx_id,
    payerUserId: row.payer_user_id,
    ridePassengerId: row.ride_passenger_id,
    failureReason: row.failure_reason,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    refunds: refunds.map(toRefundView),
  };
}

export type PaymentView = ReturnType<typeof toPaymentView>;
