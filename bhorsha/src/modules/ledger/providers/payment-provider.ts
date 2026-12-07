/**
 * The port every payment provider implements (ADR-027). PAYMENT_PROVIDER picks one at start-up:
 * "fake" for local work, Swagger and tests, or "bkash" for bKash tokenized checkout.
 *
 * Every method goes over the network, so never call one while a database transaction is open
 * (see payments.service.ts).
 */

/** Nest injection token for the chosen provider. */
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

/** The provider column of payment_intents. */
export type ProviderName = 'FAKE' | 'BKASH';

/** What the provider says about a payment. */
export type ProviderPaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

export interface ProviderPayment {
  status: ProviderPaymentStatus;
  /** The provider's transaction id once money moved (bKash trxID); needed to refund. */
  trxId: string | null;
  /** What the provider says was paid, when it says; reconciliation compares it with ours. */
  amountPaisa: number | null;
  /** Why it failed or is still pending, in the provider's words. */
  message?: string;
}

export interface ProviderRefund {
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  refundRef: string | null;
  message?: string;
}

export interface PaymentProvider {
  readonly name: ProviderName;

  /**
   * Starts a checkout. The payer goes to checkoutUrl; the provider sends them back to returnUrl.
   * invoice is our own reference for the payment (the intent id).
   */
  createCheckout(input: {
    invoice: string;
    amountPaisa: number;
    payerReference: string;
    returnUrl: string;
  }): Promise<{ providerRef: string; checkoutUrl: string }>;

  /**
   * Completes a checkout the payer approved (bKash: execute) and returns the real status.
   * Before the payer approves it is still PENDING; calling it again after success is harmless.
   */
  complete(providerRef: string): Promise<ProviderPayment>;

  /** Asks for the real status without changing anything (reconciliation). */
  getStatus(providerRef: string): Promise<ProviderPayment>;

  /**
   * Refunds all or part of a successful payment. refundId is ours: asking again for the same
   * refundId must not refund twice (the sweep retries refunds a crash left PENDING).
   */
  refund(input: {
    providerRef: string;
    trxId: string | null;
    amountPaisa: number;
    reason: string;
    refundId: number;
    /** A retry of a refund that may have gone through before a crash. */
    retry?: boolean;
    /**
     * On a retry: the payment has no other refund done or under way, so a refund the provider
     * reports for the payment can only be this one.
     */
    soleRefund?: boolean;
  }): Promise<ProviderRefund>;
}

/** Tk as providers want it: "120.50" (two decimals, no float rounding). */
export function formatTk(paisa: number): string {
  const whole = Math.floor(paisa / 100);
  const cents = String(paisa % 100).padStart(2, '0');
  return `${whole}.${cents}`;
}

/** "120.5" or "120.50" Tk to paisa, without float rounding; null when it isn't an amount. */
export function parseTk(amount: unknown): number | null {
  if (typeof amount !== 'string' && typeof amount !== 'number') {
    return null;
  }
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount).trim());
  if (!match) {
    return null;
  }
  return Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}
