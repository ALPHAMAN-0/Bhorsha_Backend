import type { LedgerEntry, Payment } from './types';

export type PeriodName = 'today' | 'week' | 'month' | 'all';

export const PERIODS: { name: PeriodName; label: string }[] = [
  { name: 'today', label: 'Today' },
  { name: 'week', label: '7 days' },
  { name: 'month', label: '30 days' },
  { name: 'all', label: 'All' },
];

const DAY_MS = 86_400_000;
/** Bangladesh is UTC+6 all year. */
const DHAKA_MS = 6 * 3_600_000;

/** The start of a period as whole Dhaka days, for GET /drivers/me/earnings. */
export function periodStart(name: PeriodName, now: number): { from?: string } {
  if (name === 'all') {
    return {};
  }
  const today = Math.floor((now + DHAKA_MS) / DAY_MS) * DAY_MS - DHAKA_MS;
  const days = { today: 0, week: 6, month: 29 }[name];
  return { from: new Date(today - days * DAY_MS).toISOString() };
}

const ENTRY_WORDS: Record<string, string> = {
  CASH_FARE: 'Commission on a cash fare',
  DIGITAL_FARE: 'bKash fare',
  DUES_PAID: 'You paid Bhorsha',
  CHANGE_TO_CREDIT: 'Change you owed a rider',
  CREDIT_USED: 'Rider paid with credit',
  CANCELLATION_FEE: 'Cancellation fee',
  FEES_COLLECTED: 'Fee you collected for Bhorsha',
  JAM_PROTECTION: 'Jam protection',
  REFUND_DUE: 'Refund to a rider',
  REFUND_PAID: 'Refund to a rider',
  REVERSAL: 'Correction',
};

export function entryWords(entry: LedgerEntry): string {
  return ENTRY_WORDS[entry.kind] ?? entry.kind.toLowerCase().replace(/_/g, ' ');
}

/** "Tk 1,240", for a small box: the Earnings page has the paisa. */
export function wholeTk(amount: number): string {
  const whole = Math.round(amount);
  return `${whole < 0 ? '−' : ''}Tk ${Math.abs(whole).toLocaleString('en-US')}`;
}

/** Who owes whom, from the API's netTk (negative: the driver owes Bhorsha). */
export function balanceWords(netTk: number): {
  label: string;
  amountTk: number;
} {
  return {
    label: netTk > 0 ? 'We owe you' : 'You owe',
    amountTk: Math.abs(netTk),
  };
}

/** "+Tk 30.00" or "−Tk 12.50". */
export function signedTk(amount: number): string {
  return `${amount < 0 ? '−' : '+'}Tk ${Math.abs(amount).toFixed(2)}`;
}

/**
 * The payment the checkout sent the driver back from. The return address has only bKash's own
 * paymentID, so it is looked up among the driver's payments.
 */
export function returnedPayment(
  payments: Payment[],
  paymentId: string | null,
): Payment | null {
  return paymentId
    ? (payments.find((p) => p.providerRef === paymentId) ?? null)
    : null;
}

/** The checkout's status, if it is one the API knows. */
export function checkoutStatus(raw: string | null): string | undefined {
  return raw && ['success', 'failure', 'cancel'].includes(raw)
    ? raw
    : undefined;
}
