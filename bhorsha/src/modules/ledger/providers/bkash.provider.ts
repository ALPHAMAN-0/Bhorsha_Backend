import {
  formatTk,
  parseTk,
  type PaymentProvider,
  type ProviderPayment,
  type ProviderRefund,
} from './payment-provider.js';

/** bKash credentials and address (README §20), from BKASH_* settings, never from code. */
export interface BkashSettings {
  /** e.g. https://tokenized.sandbox.bka.sh/v1.2.0-beta for the sandbox. */
  baseUrl: string;
  appKey: string;
  appSecret: string;
  username: string;
  password: string;
  /** Per request; bKash answers in a few seconds. */
  timeoutMs?: number;
}

/** The fields of bKash answers this adapter reads. */
interface BkashBody {
  statusCode?: string;
  statusMessage?: string;
  errorCode?: string;
  errorMessage?: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number | string;
  paymentID?: string;
  bkashURL?: string;
  trxID?: string;
  transactionStatus?: string;
  amount?: string;
  currency?: string;
  refundTrxID?: string;
}

/** bKash could not be reached, or refused the request: the caller retries or gives up. */
export class BkashError extends Error {}

/**
 * PAYMENT_PROVIDER=bkash: bKash tokenized checkout v1.2.0-beta (developer.bka.sh): grant token,
 * create, execute, query, refund. Sandbox first; production needs merchant onboarding (README
 * risk R4).
 *
 * The id_token lasts an hour and is refreshed before it runs out; one token request at a time.
 * Credentials and tokens are never logged or put in error messages.
 */
export class BkashPaymentProvider implements PaymentProvider {
  readonly name = 'BKASH' as const;
  private token: { idToken: string; refreshToken: string | null; expiresAt: number } | null = null;
  private tokenRequest: Promise<string> | null = null;
  private readonly timeoutMs: number;

  constructor(
    private readonly settings: BkashSettings,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.timeoutMs = settings.timeoutMs ?? 15_000;
  }

  async createCheckout(input: {
    invoice: string;
    amountPaisa: number;
    payerReference: string;
    returnUrl: string;
  }): Promise<{ providerRef: string; checkoutUrl: string }> {
    const body = await this.call('/tokenized/checkout/create', {
      mode: '0011',
      payerReference: input.payerReference,
      callbackURL: input.returnUrl,
      amount: formatTk(input.amountPaisa),
      currency: 'BDT',
      intent: 'sale',
      merchantInvoiceNumber: input.invoice,
    });
    if (body.statusCode !== '0000' || !body.paymentID || !body.bkashURL) {
      throw new BkashError(`bKash did not create the payment: ${describe(body)}`);
    }
    return { providerRef: body.paymentID, checkoutUrl: body.bkashURL };
  }

  async complete(providerRef: string): Promise<ProviderPayment> {
    const body = await this.call('/tokenized/checkout/execute', { paymentID: providerRef });
    if (body.transactionStatus === 'Completed' && body.trxID) {
      return toPayment(body);
    }
    // Not approved yet, already executed, cancelled...: the status query says which.
    return this.getStatus(providerRef);
  }

  /**
   * The payment's status at bKash. An answer without a transaction status (an error code, an
   * unknown payment) is PENDING, never FAILED: only bKash saying so ends a payment.
   */
  async getStatus(providerRef: string): Promise<ProviderPayment> {
    const body = await this.call('/tokenized/checkout/payment/status', { paymentID: providerRef });
    if (!body.transactionStatus) {
      return { status: 'PENDING', trxId: null, amountPaisa: null, message: describe(body) };
    }
    return toPayment(body);
  }

  async refund(input: {
    providerRef: string;
    trxId: string | null;
    amountPaisa: number;
    reason: string;
    refundId: number;
    retry?: boolean;
    soleRefund?: boolean;
  }): Promise<ProviderRefund> {
    if (!input.trxId) {
      return { status: 'FAILED', refundRef: null, message: 'The payment has no bKash transaction to refund' };
    }
    if (input.retry) {
      // The first try may have gone through before a crash: ask first (paymentID and trxID only).
      // bKash reports a refund of the payment, not which of ours it was. It is this one only when
      // the payment has no other refund and the amount matches; otherwise nothing is sent again
      // (it could pay the rider twice): it stays PENDING and an admin checks the merchant portal.
      const done = await this.call('/tokenized/checkout/payment/refund', {
        paymentID: input.providerRef,
        trxID: input.trxId,
      });
      if (done.refundTrxID) {
        return input.soleRefund && parseTk(done.amount) === input.amountPaisa
          ? toRefund(done)
          : {
              status: 'PENDING',
              refundRef: null,
              message: `bKash reports refund ${done.refundTrxID} of this payment, which may be another one: check it in the merchant portal`,
            };
      }
    }
    const body = await this.call('/tokenized/checkout/payment/refund', {
      paymentID: input.providerRef,
      trxID: input.trxId,
      amount: formatTk(input.amountPaisa),
      sku: `refund-${input.refundId}`,
      reason: input.reason.slice(0, 255),
    });
    return toRefund(body);
  }

  /** POST to a checkout endpoint with the current id_token. */
  private async call(path: string, payload: Record<string, string>): Promise<BkashBody> {
    const idToken = await this.idToken();
    return this.post(path, payload, {
      Authorization: idToken,
      'X-App-Key': this.settings.appKey,
    });
  }

  private async idToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 60_000 > Date.now()) {
      return this.token.idToken;
    }
    this.tokenRequest ??= this.fetchToken().finally(() => {
      this.tokenRequest = null;
    });
    return this.tokenRequest;
  }

  /** Refreshes the token when there is a refresh token, else grants a new one. */
  private async fetchToken(): Promise<string> {
    const credentials = { app_key: this.settings.appKey, app_secret: this.settings.appSecret };
    const headers = { username: this.settings.username, password: this.settings.password };
    const refreshToken = this.token?.refreshToken;
    let body: BkashBody | null = null;
    if (refreshToken) {
      body = await this.post('/tokenized/checkout/token/refresh', { ...credentials, refresh_token: refreshToken }, headers).catch(
        () => null,
      );
    }
    if (!body?.id_token) {
      body = await this.post('/tokenized/checkout/token/grant', credentials, headers);
    }
    if (!body.id_token) {
      this.token = null;
      throw new BkashError(`bKash refused the token request: ${describe(body)}`);
    }
    this.token = {
      idToken: body.id_token,
      refreshToken: body.refresh_token ?? null,
      expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000,
    };
    return body.id_token;
  }

  private async post(path: string, payload: Record<string, string>, headers: Record<string, string>): Promise<BkashBody> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.settings.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new BkashError(`bKash could not be reached (${path}): ${(error as Error).name}`);
    }
    if (!response.ok) {
      throw new BkashError(`bKash answered HTTP ${response.status} (${path})`);
    }
    try {
      return (await response.json()) as BkashBody;
    } catch {
      throw new BkashError(`bKash sent an answer that is not JSON (${path})`);
    }
  }
}

/** bKash transaction statuses that end a payment without the money moving. */
const FAILED_STATUSES = new Set(['Cancelled', 'Failed', 'Expired', 'Declined']);

/**
 * Completed is paid, but only with a transaction id and an amount in BDT this adapter can read:
 * without them nothing is recorded (PENDING: the sweep and the nightly check ask again). A final
 * failure is FAILED; anything else (Initiated, Authorized...) is PENDING.
 */
function toPayment(body: BkashBody): ProviderPayment {
  const status = body.transactionStatus;
  const amountPaisa = parseTk(body.amount);
  if (status === 'Completed') {
    const readable = body.trxID && amountPaisa !== null && (body.currency === undefined || body.currency === 'BDT');
    return readable
      ? { status: 'SUCCEEDED', trxId: body.trxID!, amountPaisa }
      : {
          status: 'PENDING',
          trxId: body.trxID ?? null,
          amountPaisa,
          message: `bKash says Completed without a transaction id or a BDT amount (${body.currency ?? 'no currency'})`,
        };
  }
  return {
    status: status && FAILED_STATUSES.has(status) ? 'FAILED' : 'PENDING',
    trxId: body.trxID ?? null,
    amountPaisa,
    message: `bKash says ${status ?? describe(body)}`,
  };
}

/**
 * A refund answer: a refund transaction id means bKash made the refund (Completed) or is making
 * it; an error code with no refund means it refused; anything else is not known yet (PENDING, so
 * the sweep asks again). A refund is never taken as failed unless bKash said so.
 */
function toRefund(body: BkashBody): ProviderRefund {
  if (body.refundTrxID) {
    const status = body.transactionStatus;
    return {
      status: status === 'Completed' ? 'SUCCEEDED' : status && FAILED_STATUSES.has(status) ? 'FAILED' : 'PENDING',
      refundRef: body.refundTrxID,
      message: status === 'Completed' ? undefined : `bKash says ${status ?? 'no status'}`,
    };
  }
  const code = body.statusCode ?? body.errorCode;
  return code && code !== '0000'
    ? { status: 'FAILED', refundRef: null, message: describe(body) }
    : { status: 'PENDING', refundRef: null, message: describe(body) };
}

/** bKash's own code and message, for logs and failure reasons (never secrets). */
function describe(body: BkashBody): string {
  const code = body.statusCode ?? body.errorCode ?? 'no code';
  const message = body.statusMessage ?? body.errorMessage ?? 'no message';
  return `${code} ${message}`.slice(0, 200);
}
