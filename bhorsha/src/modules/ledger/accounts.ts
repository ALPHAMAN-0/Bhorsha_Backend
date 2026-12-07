/**
 * The ledger accounts (README section 14). The ledger records who owes whom. It never holds
 * riders' money as a balance they can spend or withdraw (ADR-015).
 *
 * Platform accounts have one row each; DRIVER_EARNINGS, DRIVER_DUES, RIDER_CREDIT and
 * RIDER_DUES have one row per user, made the first time it is used. A balance is
 * SUM(amount_paisa) of the account's entries (debit +, credit -), computed when it is read.
 */
export enum AccountKind {
  /** Fares paid by bKash at booking and not yet earned. Not in section 14's list; needed until drop-off. */
  FARES_HELD = 'FARES_HELD',
  /** What the platform owes a driver from digitally paid fares and jam protection (credit balance). One per driver. */
  DRIVER_EARNINGS = 'DRIVER_EARNINGS',
  /** What a driver owes the platform: commission on cash fares (debit balance). Above the dues limit they can't go online. */
  DRIVER_DUES = 'DRIVER_DUES',
  /** The platform's commission (credit balance). */
  PLATFORM_COMMISSION = 'PLATFORM_COMMISSION',
  /** Money on its way through bKash: collected or paid out, not yet settled. */
  GATEWAY_CLEARING = 'GATEWAY_CLEARING',
  /** Refunds the platform owes riders and hasn't paid yet (credit balance). */
  REFUNDS_PAYABLE = 'REFUNDS_PAYABLE',
  /** Non-withdrawable ride credit for change a driver couldn't give (credit balance). One per rider. */
  RIDER_CREDIT = 'RIDER_CREDIT',
  /** What a rider owes: cancellation fees not paid yet (debit balance). Collected with their next cash fare. */
  RIDER_DUES = 'RIDER_DUES',
  /** Platform-funded jam protection paid to drivers (README section 13; debit balance = cost). */
  JAM_PROTECTION = 'JAM_PROTECTION',
}

/** Accounts that belong to one user; the others are the platform's. */
export const USER_ACCOUNTS: readonly AccountKind[] = [
  AccountKind.DRIVER_EARNINGS,
  AccountKind.DRIVER_DUES,
  AccountKind.RIDER_CREDIT,
  AccountKind.RIDER_DUES,
];

/** An account by kind and owner (null for a platform account). */
export interface AccountRef {
  kind: AccountKind;
  ownerUserId: number | null;
}

export const platform = (kind: AccountKind): AccountRef => ({
  kind,
  ownerUserId: null,
});
export const userAccount = (
  kind: AccountKind,
  ownerUserId: number,
): AccountRef => ({ kind, ownerUserId });

/** The kinds of money event, one per recipe in postings.ts. */
export enum TransferKind {
  CASH_FARE = 'CASH_FARE',
  DIGITAL_FARE = 'DIGITAL_FARE',
  PAYMENT_RECEIVED = 'PAYMENT_RECEIVED',
  REFUND_DUE = 'REFUND_DUE',
  REFUND_PAID = 'REFUND_PAID',
  DUES_PAID = 'DUES_PAID',
  CHANGE_TO_CREDIT = 'CHANGE_TO_CREDIT',
  CREDIT_USED = 'CREDIT_USED',
  CANCELLATION_FEE = 'CANCELLATION_FEE',
  FEES_COLLECTED = 'FEES_COLLECTED',
  JAM_PROTECTION = 'JAM_PROTECTION',
  REVERSAL = 'REVERSAL',
}
