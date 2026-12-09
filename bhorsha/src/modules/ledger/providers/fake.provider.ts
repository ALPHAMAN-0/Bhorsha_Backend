import { randomUUID } from 'node:crypto';
import type {
  PaymentProvider,
  ProviderPayment,
  ProviderRefund,
} from './payment-provider.js';

/** What the payer chose on the fake checkout page. */
export type FakeOutcome = 'success' | 'failure' | 'cancel';

interface FakePayment {
  amountPaisa: number;
  returnUrl: string;
  /** null until the payer has been to the checkout page. */
  outcome: FakeOutcome | null;
  status: ProviderPayment['status'];
  trxId: string | null;
  refunds: Map<number, { amountPaisa: number; refundRef: string }>;
}

/**
 * PAYMENT_PROVIDER=fake: no network, nothing to sign up for (ADR-027). It behaves like bKash
 * tokenized checkout: the checkout URL is a page of this API (GET /payments/fake-checkout/:ref)
 * where the payer "approves" (or fails, or cancels) and is sent back to the return URL; then
 * complete() captures the money. Payments live in memory, so they are gone after a restart.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'FAKE' as const;
  private readonly payments = new Map<string, FakePayment>();
  private trxCounter = 0;
  /** Test hook: how many of the next completions fail at the provider. */
  private failures = 0;
  /** Test hook: how many of the next refunds the provider refuses. */
  private refusals = 0;

  /** apiUrl: this API's public address, for the checkout page (PUBLIC_API_URL). */
  constructor(private readonly apiUrl: string) {}

  createCheckout(input: {
    invoice: string;
    amountPaisa: number;
    payerReference: string;
    returnUrl: string;
  }): Promise<{ providerRef: string; checkoutUrl: string }> {
    const providerRef = `FAKE-${input.invoice}-${randomUUID().slice(0, 8)}`;
    this.payments.set(providerRef, {
      amountPaisa: input.amountPaisa,
      returnUrl: input.returnUrl,
      outcome: null,
      status: 'PENDING',
      trxId: null,
      refunds: new Map(),
    });
    return Promise.resolve({
      providerRef,
      checkoutUrl: `${this.apiUrl}/api/v1/payments/fake-checkout/${providerRef}`,
    });
  }

  /**
   * The payer's choice on the checkout page. Returns where to send them back to, with what
   * bKash adds to its callback (paymentID and status), or null for an unknown payment.
   */
  choose(providerRef: string, outcome: FakeOutcome): string | null {
    const payment = this.payments.get(providerRef);
    if (!payment) {
      return null;
    }
    if (payment.status === 'PENDING') {
      payment.outcome = outcome;
    }
    const separator = payment.returnUrl.includes('?') ? '&' : '?';
    return `${payment.returnUrl}${separator}paymentID=${encodeURIComponent(providerRef)}&status=${payment.outcome ?? outcome}`;
  }

  /** Test hook: the next `count` completions fail as if bKash declined them. */
  failNext(count = 1): void {
    this.failures += count;
  }

  /** Test hook: the next `count` new refunds are refused, as bKash refuses some. */
  refuseNextRefund(count = 1): void {
    this.refusals += count;
  }

  complete(providerRef: string): Promise<ProviderPayment> {
    const payment = this.payments.get(providerRef);
    if (!payment) {
      return Promise.resolve(unknown());
    }
    if (payment.status === 'PENDING' && payment.outcome !== null) {
      if (payment.outcome !== 'success' || this.failures > 0) {
        if (payment.outcome === 'success') {
          this.failures -= 1;
        }
        payment.status = 'FAILED';
      } else {
        payment.status = 'SUCCEEDED';
        this.trxCounter += 1;
        payment.trxId = `FAKETRX${String(this.trxCounter).padStart(6, '0')}`;
      }
    }
    return Promise.resolve(view(payment));
  }

  getStatus(providerRef: string): Promise<ProviderPayment> {
    const payment = this.payments.get(providerRef);
    return Promise.resolve(payment ? view(payment) : unknown());
  }

  refund(input: {
    providerRef: string;
    trxId: string | null;
    amountPaisa: number;
    reason: string;
    refundId: number;
    retry?: boolean;
    soleRefund?: boolean;
  }): Promise<ProviderRefund> {
    const payment = this.payments.get(input.providerRef);
    if (!payment || payment.status !== 'SUCCEEDED') {
      return Promise.resolve({ status: 'FAILED', refundRef: null, message: 'No such successful payment' });
    }
    const done = payment.refunds.get(input.refundId);
    if (done) {
      return Promise.resolve({ status: 'SUCCEEDED', refundRef: done.refundRef }); // asked again: same refund
    }
    if (this.refusals > 0) {
      this.refusals -= 1;
      return Promise.resolve({ status: 'FAILED', refundRef: null, message: 'Refund refused (test)' });
    }
    const refunded = [...payment.refunds.values()].reduce((sum, r) => sum + r.amountPaisa, 0);
    if (refunded + input.amountPaisa > payment.amountPaisa) {
      return Promise.resolve({ status: 'FAILED', refundRef: null, message: 'Refund is more than what was paid' });
    }
    const refundRef = `FAKEREF${input.refundId}`;
    payment.refunds.set(input.refundId, { amountPaisa: input.amountPaisa, refundRef });
    return Promise.resolve({ status: 'SUCCEEDED', refundRef });
  }
}

function view(payment: FakePayment): ProviderPayment {
  return {
    status: payment.status,
    trxId: payment.trxId,
    amountPaisa: payment.amountPaisa,
    message: payment.status === 'FAILED' ? `The payer chose "${payment.outcome}"` : undefined,
  };
}

/** A payment the fake provider doesn't know: never started, or the API restarted since. */
function unknown(): ProviderPayment {
  return { status: 'FAILED', trxId: null, amountPaisa: null, message: 'Unknown payment (the fake provider keeps payments in memory)' };
}
