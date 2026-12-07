import { FakePaymentProvider } from './fake.provider.js';
import { formatTk, parseTk } from './payment-provider.js';

const checkout = {
  invoice: '12',
  amountPaisa: 12_050,
  payerReference: '3',
  returnUrl: 'http://localhost:3003/payments/return',
};

describe('FakePaymentProvider', () => {
  it('pays only after the payer approved at the checkout page', async () => {
    const provider = new FakePaymentProvider('http://localhost:3000');
    const { providerRef, checkoutUrl } = await provider.createCheckout(checkout);
    expect(checkoutUrl).toBe(`http://localhost:3000/api/v1/payments/fake-checkout/${providerRef}`);

    expect((await provider.complete(providerRef)).status).toBe('PENDING');
    expect(provider.choose(providerRef, 'success')).toBe(
      `http://localhost:3003/payments/return?paymentID=${providerRef}&status=success`,
    );
    const paid = await provider.complete(providerRef);
    expect(paid).toMatchObject({ status: 'SUCCEEDED', amountPaisa: 12_050 });
    expect(paid.trxId).toMatch(/^FAKETRX\d{6}$/);
    // Completing again changes nothing.
    expect(await provider.complete(providerRef)).toEqual(paid);
    expect(await provider.getStatus(providerRef)).toEqual(paid);
  });

  it('fails a cancelled checkout, and a payment set to fail', async () => {
    const provider = new FakePaymentProvider('http://api');
    const cancelled = await provider.createCheckout(checkout);
    provider.choose(cancelled.providerRef, 'cancel');
    expect((await provider.complete(cancelled.providerRef)).status).toBe('FAILED');

    provider.failNext();
    const declined = await provider.createCheckout(checkout);
    provider.choose(declined.providerRef, 'success');
    expect((await provider.complete(declined.providerRef)).status).toBe('FAILED');
    // Only the next one failed.
    const next = await provider.createCheckout(checkout);
    provider.choose(next.providerRef, 'success');
    expect((await provider.complete(next.providerRef)).status).toBe('SUCCEEDED');
  });

  it('knows nothing of payments it never started', async () => {
    const provider = new FakePaymentProvider('http://api');
    expect(provider.choose('FAKE-1-nope', 'success')).toBeNull();
    expect(await provider.getStatus('FAKE-1-nope')).toMatchObject({ status: 'FAILED', amountPaisa: null });
  });

  it('refunds once per refund id, never more than was paid', async () => {
    const provider = new FakePaymentProvider('http://api');
    const { providerRef } = await provider.createCheckout(checkout);
    provider.choose(providerRef, 'success');
    const { trxId } = await provider.complete(providerRef);
    const refund = { providerRef, trxId, reason: 'test', retry: false };

    expect(await provider.refund({ ...refund, amountPaisa: 5000, refundId: 1 })).toEqual({
      status: 'SUCCEEDED',
      refundRef: 'FAKEREF1',
    });
    // Asked again for the same refund: the same answer, nothing more refunded.
    expect((await provider.refund({ ...refund, amountPaisa: 5000, refundId: 1, retry: true })).refundRef).toBe('FAKEREF1');
    expect((await provider.refund({ ...refund, amountPaisa: 7051, refundId: 2 })).status).toBe('FAILED');
    expect((await provider.refund({ ...refund, amountPaisa: 7050, refundId: 2 })).status).toBe('SUCCEEDED');
  });
});

describe('Tk amounts for providers', () => {
  it.each([
    [12_050, '120.50'],
    [5, '0.05'],
    [100, '1.00'],
  ])('formats %i paisa as %s', (paisa, tk) => {
    expect(formatTk(paisa)).toBe(tk);
    expect(parseTk(tk)).toBe(paisa);
  });

  it('reads bKash amounts without float rounding, and refuses what is not an amount', () => {
    expect(parseTk('120.5')).toBe(12_050);
    expect(parseTk('1.1')).toBe(110);
    expect(parseTk(250)).toBe(25_000);
    expect(parseTk('-1')).toBeNull();
    expect(parseTk('1.234')).toBeNull();
    expect(parseTk(undefined)).toBeNull();
  });
});
