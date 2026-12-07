import { BkashError, BkashPaymentProvider } from './bkash.provider.js';

const settings = {
  baseUrl: 'https://tokenized.sandbox.bka.sh/v1.2.0-beta',
  appKey: 'test-app-key',
  appSecret: 'test-app-secret',
  username: 'test-user',
  password: 'test-password',
};

interface Call {
  path: string;
  headers: Record<string, string>;
  body: Record<string, string>;
}

/** A fetch that answers bKash paths from a script, and records every call. */
function scriptedFetch(answers: Record<string, unknown[]>) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    const path = href.replace(settings.baseUrl, '');
    calls.push({
      path,
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(init?.body as string) as Record<string, string>,
    });
    const queue = answers[path];
    if (!queue || queue.length === 0) {
      throw new Error(`No answer scripted for ${path}`);
    }
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    if (answer instanceof Error) {
      throw answer;
    }
    return new Response(JSON.stringify(answer), { status: 200 });
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

const GRANT = { id_token: 'id-token-1', refresh_token: 'refresh-1', expires_in: 3600 };

describe('BkashPaymentProvider', () => {
  it('grants a token once, then creates the checkout with the amount in Tk', async () => {
    const { fetchFn, calls } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/create': [
        { statusCode: '0000', paymentID: 'TR0011A', bkashURL: 'https://sandbox.bka.sh/pay/TR0011A' },
      ],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    const input = { invoice: '42', amountPaisa: 12_050, payerReference: '3', returnUrl: 'https://app/return' };

    expect(await bkash.createCheckout(input)).toEqual({
      providerRef: 'TR0011A',
      checkoutUrl: 'https://sandbox.bka.sh/pay/TR0011A',
    });
    await bkash.createCheckout(input);

    expect(calls.map((call) => call.path)).toEqual([
      '/tokenized/checkout/token/grant',
      '/tokenized/checkout/create',
      '/tokenized/checkout/create',
    ]);
    expect(calls[0].headers).toMatchObject({ username: 'test-user', password: 'test-password' });
    expect(calls[0].body).toEqual({ app_key: 'test-app-key', app_secret: 'test-app-secret' });
    expect(calls[1].headers).toMatchObject({ Authorization: 'id-token-1', 'X-App-Key': 'test-app-key' });
    expect(calls[1].body).toMatchObject({
      mode: '0011',
      amount: '120.50',
      currency: 'BDT',
      intent: 'sale',
      merchantInvoiceNumber: '42',
      callbackURL: 'https://app/return',
    });
  });

  it('asks for one token when calls arrive together', async () => {
    const { fetchFn, calls } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/payment/status': [{ statusCode: '0000', transactionStatus: 'Initiated' }],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    await Promise.all([bkash.getStatus('A'), bkash.getStatus('B'), bkash.getStatus('C')]);
    expect(calls.filter((call) => call.path.endsWith('/token/grant'))).toHaveLength(1);
  });

  it('records a completed execute as paid, with the trxID and amount', async () => {
    const { fetchFn } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/execute': [
        { statusCode: '0000', transactionStatus: 'Completed', trxID: 'BFT1', amount: '120.50' },
      ],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    expect(await bkash.complete('TR0011A')).toEqual({ status: 'SUCCEEDED', trxId: 'BFT1', amountPaisa: 12_050 });
  });

  it('records nothing for a Completed answer without an amount, a trxID or in another currency', async () => {
    const { fetchFn } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/payment/status': [
        { statusCode: '0000', transactionStatus: 'Completed', trxID: 'BFT1' },
        { statusCode: '0000', transactionStatus: 'Completed', amount: '120.50' },
        { statusCode: '0000', transactionStatus: 'Completed', trxID: 'BFT1', amount: '120.50', currency: 'USD' },
        { statusCode: '0000', transactionStatus: 'Completed', trxID: 'BFT1', amount: '120.50', currency: 'BDT' },
      ],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    expect((await bkash.getStatus('TR0011A')).status).toBe('PENDING');
    expect((await bkash.getStatus('TR0011A')).status).toBe('PENDING');
    expect((await bkash.getStatus('TR0011A')).status).toBe('PENDING');
    expect(await bkash.getStatus('TR0011A')).toEqual({ status: 'SUCCEEDED', trxId: 'BFT1', amountPaisa: 12_050 });
  });

  it('asks for the status when execute does not complete, and only fails on a final status', async () => {
    const { fetchFn } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/execute': [{ statusCode: '2056', statusMessage: 'Invalid Payment State' }],
      '/tokenized/checkout/payment/status': [
        { statusCode: '0000', transactionStatus: 'Initiated', amount: '120.50' },
        { statusCode: '0000', transactionStatus: 'Cancelled', amount: '120.50' },
        { statusCode: '2023', statusMessage: 'Insufficient Balance' },
        { statusCode: '0000', transactionStatus: 'SomethingNew' },
      ],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    expect((await bkash.complete('TR0011A')).status).toBe('PENDING');
    expect((await bkash.complete('TR0011A')).status).toBe('FAILED');
    // No transaction status, or one this adapter doesn't know: not final.
    expect((await bkash.getStatus('TR0011A')).status).toBe('PENDING');
    expect((await bkash.getStatus('TR0011A')).status).toBe('PENDING');
  });

  it('refunds with the refund id as sku, and takes no refund id as no refund', async () => {
    const { fetchFn, calls } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/payment/refund': [
        { transactionStatus: 'Completed', refundTrxID: 'RFD1', amount: '50.00', originalTrxID: 'BFT1' },
        { statusCode: '2071', statusMessage: 'Refund not allowed' },
        { completedTime: 'unknown' },
      ],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    const refund = { providerRef: 'TR0011A', trxId: 'BFT1', amountPaisa: 5000, reason: 'Cancelled', refundId: 9 };

    expect(await bkash.refund(refund)).toMatchObject({ status: 'SUCCEEDED', refundRef: 'RFD1' });
    expect(calls.at(-1)!.body).toEqual({
      paymentID: 'TR0011A',
      trxID: 'BFT1',
      amount: '50.00',
      sku: 'refund-9',
      reason: 'Cancelled',
    });
    expect(await bkash.refund(refund)).toMatchObject({ status: 'FAILED', refundRef: null });
    // An answer that says neither: ask again later, never assume it failed.
    expect(await bkash.refund(refund)).toMatchObject({ status: 'PENDING', refundRef: null });
    expect(await bkash.refund({ ...refund, trxId: null })).toMatchObject({ status: 'FAILED' });
  });

  it('on a retry, finds a refund that already went through instead of refunding again', async () => {
    const { fetchFn, calls } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/payment/refund': [
        { transactionStatus: 'Completed', refundTrxID: 'RFD1', amount: '50.00' },
      ],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    const result = await bkash.refund({
      providerRef: 'TR0011A',
      trxId: 'BFT1',
      amountPaisa: 5000,
      reason: 'Cancelled',
      refundId: 9,
      retry: true,
      soleRefund: true,
    });
    expect(result).toMatchObject({ status: 'SUCCEEDED', refundRef: 'RFD1' });
    const refundCalls = calls.filter((call) => call.path.endsWith('/refund'));
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0].body).toEqual({ paymentID: 'TR0011A', trxID: 'BFT1' });
  });

  const retry = { providerRef: 'TR0011A', trxId: 'BFT1', amountPaisa: 5000, reason: 'Cancelled', refundId: 9, retry: true };

  it('on a retry, never sends again a refund bKash may already have paid', async () => {
    const { fetchFn, calls } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/payment/refund': [
        { transactionStatus: 'Completed', refundTrxID: 'RFD1', amount: '50.00' },
        { transactionStatus: 'Completed', refundTrxID: 'RFD1', amount: '20.00' },
      ],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    // The payment has another refund: the one bKash reports may be that one.
    expect(await bkash.refund({ ...retry, soleRefund: false })).toMatchObject({ status: 'PENDING', refundRef: null });
    // Its only refund, but bKash reports another amount (one made by hand in the portal?).
    expect(await bkash.refund({ ...retry, soleRefund: true })).toMatchObject({ status: 'PENDING', refundRef: null });
    const sent = calls.filter((call) => call.path.endsWith('/refund')).map((call) => call.body);
    expect(sent).toEqual([
      { paymentID: 'TR0011A', trxID: 'BFT1' },
      { paymentID: 'TR0011A', trxID: 'BFT1' },
    ]);
  });

  it('on a retry, sends the refund when bKash has no refund of the payment', async () => {
    const { fetchFn, calls } = scriptedFetch({
      '/tokenized/checkout/token/grant': [GRANT],
      '/tokenized/checkout/payment/refund': [
        { statusCode: '2071', statusMessage: 'No refund found for this payment' },
        { statusCode: '0000', transactionStatus: 'Completed', refundTrxID: 'RFD2', amount: '50.00' },
      ],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    expect(await bkash.refund({ ...retry, soleRefund: false })).toMatchObject({ status: 'SUCCEEDED', refundRef: 'RFD2' });
    const sent = calls.filter((call) => call.path.endsWith('/refund')).map((call) => call.body);
    expect(sent[1]).toMatchObject({ paymentID: 'TR0011A', trxID: 'BFT1', amount: '50.00', sku: 'refund-9' });
  });

  it('never puts credentials or tokens in its errors', async () => {
    const { fetchFn } = scriptedFetch({
      '/tokenized/checkout/token/grant': [{ statusCode: '2001', statusMessage: 'Invalid App Key' }],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    const error = await bkash.getStatus('TR0011A').catch((e: Error) => e);
    expect(error).toBeInstanceOf(BkashError);
    const message = (error as Error).message;
    for (const secret of Object.values(settings).slice(1)) {
      expect(message).not.toContain(secret);
    }

    const down = scriptedFetch({ '/tokenized/checkout/token/grant': [new TypeError('fetch failed')] });
    const unreachable = await new BkashPaymentProvider(settings, down.fetchFn).getStatus('X').catch((e: Error) => e);
    expect((unreachable as Error).message).toBe('bKash could not be reached (/tokenized/checkout/token/grant): TypeError');
  });

  it('refreshes the token before it runs out', async () => {
    const { fetchFn, calls } = scriptedFetch({
      '/tokenized/checkout/token/grant': [{ ...GRANT, expires_in: 30 }],
      '/tokenized/checkout/token/refresh': [{ id_token: 'id-token-2', refresh_token: 'refresh-2', expires_in: 3600 }],
      '/tokenized/checkout/payment/status': [{ statusCode: '0000', transactionStatus: 'Initiated' }],
    });
    const bkash = new BkashPaymentProvider(settings, fetchFn);
    await bkash.getStatus('A'); // the 30-second token is already inside the 60-second margin
    await bkash.getStatus('B');
    expect(calls.map((call) => call.path)).toEqual([
      '/tokenized/checkout/token/grant',
      '/tokenized/checkout/payment/status',
      '/tokenized/checkout/token/refresh',
      '/tokenized/checkout/payment/status',
    ]);
    expect(calls[2].body).toMatchObject({ refresh_token: 'refresh-1' });
    expect(calls[3].headers).toMatchObject({ Authorization: 'id-token-2' });
  });
});
