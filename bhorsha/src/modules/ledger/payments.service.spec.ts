import { ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { PaymentPurpose } from './entities/payment-intent.entity.js';
import type { LedgerService } from './ledger.service.js';
import type { IntentRow, RefundRow } from './payment-views.js';
import { PaymentsService, ReturnTo } from './payments.service.js';
import type { PaymentProvider, ProviderPayment, ProviderRefund } from './providers/payment-provider.js';

/**
 * payment_intents and payment_refunds in memory, behind the QueryRunner interface: enough to
 * run PaymentsService's SQL by what each statement does, with the WHERE status = 'PENDING'
 * guards that make repeated and racing requests safe.
 */
function memoryPayments() {
  const intents = new Map<number, IntentRow>();
  const refunds = new Map<number, RefundRow>();
  /** Every statement, in order, so a test can check what happened before what. */
  const log: string[] = [];

  function run(sql: string, params: unknown[] = []): unknown[] {
    const p = params as never[];
    const intent = () => intents.get(Number(p[0]));
    if (sql.includes('INSERT INTO payment_intents')) {
      const now = new Date();
      const row: IntentRow = {
        id: intents.size + 1,
        purpose: p[0],
        payer_user_id: p[1],
        ride_passenger_id: p[2],
        amount_paisa: p[3],
        refunded_paisa: 0,
        provider: p[4],
        provider_ref: null,
        provider_trx_id: null,
        checkout_url: null,
        status: 'PENDING',
        failure_reason: null,
        expires_at: new Date(now.getTime() + 30 * 60_000),
        created_at: now,
        updated_at: now,
        completed_at: null,
        settled_at: null,
      };
      intents.set(row.id, row);
      log.push(`insert intent ${row.id}`);
      return [{ ...row }];
    }
    if (sql.includes('SET provider_ref = $2')) {
      const row = intent();
      if (!row || row.status !== 'PENDING') return [];
      Object.assign(row, { provider_ref: p[1], checkout_url: p[2] });
      return [{ ...row }];
    }
    if (sql.includes("SET status = 'SUCCEEDED'")) {
      const row = intent();
      if (!row || row.status !== 'PENDING') return [];
      Object.assign(row, { status: 'SUCCEEDED', provider_trx_id: p[1] ?? row.provider_trx_id, completed_at: new Date() });
      log.push(`intent ${row.id} SUCCEEDED`);
      return [{ ...row }];
    }
    if (sql.includes('SET status = $2, failure_reason = $3')) {
      const row = intent();
      if (!row || row.status !== 'PENDING') return [];
      Object.assign(row, { status: p[1], failure_reason: p[2], completed_at: new Date() });
      log.push(`intent ${row.id} ${row.status}`);
      return [{ ...row }];
    }
    if (sql.includes('SET refunded_paisa = refunded_paisa + $2')) {
      intent()!.refunded_paisa += Number(p[1]);
      return [];
    }
    if (sql.includes('SET refunded_paisa = refunded_paisa - $2')) {
      intent()!.refunded_paisa -= Number(p[1]);
      return [];
    }
    if (sql.includes("SET status = 'REFUNDED'")) {
      intent()!.status = 'REFUNDED';
      return [];
    }
    if (sql.includes("purpose = 'RIDE_FARE' AND status IN ('PENDING', 'SUCCEEDED')")) {
      return [...intents.values()].filter(
        (row) => row.ride_passenger_id === p[0] && ['PENDING', 'SUCCEEDED'].includes(row.status),
      );
    }
    if (sql.includes("purpose = 'RIDE_FARE' AND status = 'SUCCEEDED'")) {
      return [...intents.values()].filter((row) => row.ride_passenger_id === p[0] && row.status === 'SUCCEEDED');
    }
    if (sql.startsWith('SELECT * FROM payment_intents WHERE id = $1')) {
      const row = intent();
      return row ? [{ ...row }] : [];
    }
    if (sql.includes('INSERT INTO payment_refunds')) {
      const row: RefundRow = {
        id: refunds.size + 1,
        payment_intent_id: p[0],
        amount_paisa: p[1],
        reason: p[2],
        case_id: p[3],
        after_settlement: p[4],
        status: 'PENDING',
        provider_refund_ref: null,
        failure_reason: null,
        requested_by: p[5],
        created_at: new Date(),
        completed_at: null,
      };
      refunds.set(row.id, row);
      log.push(`insert refund ${row.id}`);
      return [{ ...row }];
    }
    if (sql.includes('UPDATE payment_refunds SET status = $2')) {
      const row = refunds.get(Number(p[0]));
      if (!row || row.status !== 'PENDING') return [];
      Object.assign(row, { status: p[1], provider_refund_ref: p[2], failure_reason: p[3], completed_at: new Date() });
      log.push(`refund ${row.id} ${row.status}`);
      return [{ ...row }];
    }
    if (sql.includes("FROM payment_refunds WHERE payment_intent_id = $1 AND status = 'PENDING'")) {
      return [...refunds.values()].filter((row) => row.payment_intent_id === p[0] && row.status === 'PENDING');
    }
    if (sql.includes('SELECT * FROM payment_refunds WHERE id = $1')) {
      const row = refunds.get(Number(p[0]));
      return row ? [{ ...row }] : [];
    }
    if (sql.includes('FROM payment_refunds WHERE payment_intent_id = ANY')) {
      const ids = p[0] as number[];
      return [...refunds.values()].filter((row) => ids.includes(row.payment_intent_id));
    }
    if (sql.includes('SELECT count(*)::int AS count FROM payment_refunds')) {
      const others = [...refunds.values()].filter(
        (row) => row.payment_intent_id === p[0] && row.id !== p[1] && ['PENDING', 'SUCCEEDED'].includes(row.status),
      );
      return [{ count: others.length }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }

  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query: vi.fn(async (sql: string, params?: unknown[]) => ({ records: run(sql.trim(), params) })),
  };
  const dataSource = { createQueryRunner: () => runner } as unknown as DataSource;
  return { dataSource, intents, refunds, log };
}

interface Settled {
  cash: boolean;
  bkash: boolean;
  collectedBy: number | null;
}

function ledgerMock() {
  return {
    recordPayment: vi.fn(async () => ({ transferId: 1, created: true })),
    fareSettlement: vi.fn(async (): Promise<Settled> => ({ cash: false, bkash: false, collectedBy: null })),
    heldFor: vi.fn(async () => 10_000),
    refundOwedLines: vi.fn(async () => []),
    post: vi.fn(async (_tx: unknown, _transfer: { businessKey: string }) => ({ transferId: 2, created: true })),
    reverse: vi.fn(async () => ({ transferId: 3, created: true })),
  };
}
type LedgerMock = ReturnType<typeof ledgerMock>;

function providerMock(log: string[]) {
  const paid: ProviderPayment = { status: 'SUCCEEDED', trxId: 'TRX1', amountPaisa: 10_000 };
  return {
    name: 'FAKE' as const,
    createCheckout: vi.fn(async (input: { invoice: string }) => {
      log.push(`provider checkout ${input.invoice}`);
      return { providerRef: `REF-${input.invoice}`, checkoutUrl: `https://pay/${input.invoice}` };
    }),
    complete: vi.fn(async (): Promise<ProviderPayment> => {
      log.push('provider complete');
      return paid;
    }),
    getStatus: vi.fn(async (): Promise<ProviderPayment> => ({ status: 'PENDING', trxId: null, amountPaisa: 10_000 })),
    refund: vi.fn(async (input: { refundId: number }): Promise<ProviderRefund> => {
      log.push(`provider refund ${input.refundId}`);
      return { status: 'SUCCEEDED', refundRef: `RFD-${input.refundId}` };
    }),
  };
}

function setup(ledgerOverrides: Partial<LedgerMock> = {}, settings: Record<string, string> = {}) {
  const db = memoryPayments();
  const ledger = { ...ledgerMock(), ...ledgerOverrides };
  const provider = providerMock(db.log);
  const config = { get: (key: string, fallback: unknown) => settings[key] ?? fallback } as ConfigService;
  const service = new PaymentsService(
    db.dataSource,
    ledger as unknown as LedgerService,
    provider as unknown as PaymentProvider,
    config,
  );
  return { service, ledger, provider, ...db };
}

const rider: AuthUser = { id: 3, role: Role.RIDER, suspendedUntil: null };
const seatFare = {
  purpose: PaymentPurpose.RIDE_FARE,
  payerUserId: 3,
  ridePassengerId: 4,
  amountPaisa: 10_000,
};

describe('PaymentsService', () => {
  it('saves the intent as PENDING before calling the provider', async () => {
    const { service, log, intents } = setup();
    const payment = await service.start(seatFare);
    expect(log.slice(0, 2)).toEqual(['insert intent 1', 'provider checkout 1']);
    expect(payment).toMatchObject({ id: 1, status: 'PENDING', checkoutUrl: 'https://pay/1', amountTk: 100 });
    expect(intents.get(1)!.provider_ref).toBe('REF-1');
  });

  it('gives the same checkout to a payer who presses pay again', async () => {
    const { service, provider } = setup();
    const first = await service.start(seatFare);
    const again = await service.start(seatFare);
    expect(again.id).toBe(first.id);
    expect(provider.createCheckout).toHaveBeenCalledTimes(1);
  });

  it('sends the payer back to the app the payment was started in', async () => {
    const web = 'https://app.bhorsha.com/payments/return';
    const driverApp = 'https://driver.bhorsha.com/payments/return';

    const both = setup({}, { PAYMENT_RETURN_URL: web, DRIVER_PAYMENT_RETURN_URL: driverApp });
    await both.service.start({ ...seatFare, returnTo: ReturnTo.DRIVER_APP });
    expect(both.provider.createCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ returnUrl: driverApp }));
    await both.service.start({ ...seatFare, ridePassengerId: 5 });
    expect(both.provider.createCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ returnUrl: web }));

    const one = setup({}, { PAYMENT_RETURN_URL: web });
    await one.service.start({ ...seatFare, returnTo: ReturnTo.DRIVER_APP });
    expect(one.provider.createCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ returnUrl: web }));
  });

  it('closes the intent and answers 503 when the provider is down', async () => {
    const { service, provider, intents } = setup();
    provider.createCheckout.mockRejectedValueOnce(new Error('timeout'));
    await expect(service.start(seatFare)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(intents.get(1)).toMatchObject({ status: 'FAILED', provider_ref: null });
  });

  it('answers 503, and starts nothing new, when bKash is silent about the earlier payment', async () => {
    const { service, provider, intents } = setup();
    await service.start(seatFare);
    intents.get(1)!.expires_at = new Date(Date.now() - 1000); // its checkout ran out
    provider.complete.mockRejectedValueOnce(new Error('bKash could not be reached (/execute)'));

    await expect(service.start(seatFare)).rejects.toThrow(
      new ServiceUnavailableException('bKash is not answering about your earlier payment: try again in a minute'),
    );
    expect(provider.createCheckout).toHaveBeenCalledTimes(1);
    expect(intents.get(1)).toMatchObject({ status: 'PENDING' });
    expect(intents.has(2)).toBe(false);
  });

  it('confirm() asks the provider for the real status before recording anything', async () => {
    const { service, provider, ledger, log } = setup();
    await service.start(seatFare);
    provider.complete.mockResolvedValueOnce({ status: 'PENDING', trxId: null, amountPaisa: 10_000 });
    // The return URL says success, but bKash does not: nothing is recorded.
    expect((await service.confirm(rider, 1, 'success')).status).toBe('PENDING');
    expect(ledger.recordPayment).not.toHaveBeenCalled();

    const paid = await service.confirm(rider, 1, 'success');
    expect(paid).toMatchObject({ status: 'SUCCEEDED', providerTrxId: 'TRX1', checkoutUrl: null });
    expect(log.indexOf('provider complete')).toBeLessThan(log.indexOf('intent 1 SUCCEEDED'));
    expect(ledger.recordPayment).toHaveBeenCalledWith(expect.anything(), {
      id: 1,
      purpose: 'RIDE_FARE',
      payerUserId: 3,
      ridePassengerId: 4,
      amountPaisa: 10_000,
    });
  });

  it('a repeated confirm records the transfer only once', async () => {
    const { service, ledger, provider } = setup();
    await service.start(seatFare);
    // Two at once: both see PENDING and ask the provider; only one moves the intent.
    const [a, b] = await Promise.all([service.confirm(rider, 1), service.confirm(rider, 1)]);
    expect([a.status, b.status]).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    // And once more, later: the intent is final, the provider is not even asked.
    await service.confirm(rider, 1);
    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(ledger.recordPayment).toHaveBeenCalledTimes(1);
  });

  it('a failed payment records nothing in the ledger', async () => {
    const { service, ledger, provider } = setup();
    await service.start(seatFare);
    provider.complete.mockResolvedValueOnce({ status: 'FAILED', trxId: null, amountPaisa: null, message: 'Declined' });
    expect(await service.confirm(rider, 1)).toMatchObject({ status: 'FAILED', failureReason: 'Declined' });

    await service.start(seatFare); // a new attempt for the same seat
    // Cancelled at the checkout: not captured, even though bKash still shows it as started.
    expect(await service.confirm(rider, 2, 'cancel')).toMatchObject({ status: 'FAILED' });
    expect(provider.complete).toHaveBeenCalledTimes(1);
    expect(ledger.recordPayment).not.toHaveBeenCalled();
  });

  it('never records an amount the provider did not take', async () => {
    const { service, ledger, provider } = setup();
    await service.start(seatFare);
    provider.complete.mockResolvedValueOnce({ status: 'SUCCEEDED', trxId: 'TRX9', amountPaisa: 9000 });
    const payment = await service.confirm(rider, 1);
    expect(payment).toMatchObject({ status: 'FAILED' });
    expect(payment.failureReason).toContain('bKash took Tk 90, not Tk 100');
    expect(ledger.recordPayment).not.toHaveBeenCalled();
  });

  it('expires a payment the payer never finished', async () => {
    const { service, provider, intents } = setup();
    await service.start(seatFare);
    provider.complete.mockResolvedValueOnce({ status: 'PENDING', trxId: null, amountPaisa: 10_000 });
    intents.get(1)!.expires_at = new Date(Date.now() - 1000);
    expect((await service.resolvePending(intents.get(1)!)).status).toBe('EXPIRED');
  });

  it('shows a payment only to its payer and to staff', async () => {
    const { service } = setup();
    await service.start(seatFare);
    await expect(service.findOne({ ...rider, id: 99 }, 1)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.confirm({ ...rider, id: 99 }, 1)).rejects.toBeInstanceOf(ForbiddenException);
    expect((await service.findOne({ id: 1, role: Role.SUPPORT, suspendedUntil: null }, 1)).id).toBe(1);
  });

  it('a refund never exceeds the amount paid', async () => {
    const { service, provider, intents, ledger } = setup();
    await service.start(seatFare);
    await service.confirm(rider, 1);
    const refund = { intentId: 1, reason: 'Overcharged', requestedBy: 1 };

    await expect(service.refund({ ...refund, amountPaisa: 10_001 })).rejects.toBeInstanceOf(ConflictException);
    expect(await service.refund({ ...refund, amountPaisa: 6000 })).toMatchObject({ status: 'SUCCEEDED', amountTk: 60 });
    await expect(service.refund({ ...refund, amountPaisa: 4001 })).rejects.toThrow('At most Tk 40');
    expect(await service.refund({ ...refund, amountPaisa: 4000 })).toMatchObject({ status: 'SUCCEEDED' });

    expect(provider.refund).toHaveBeenCalledTimes(2);
    expect(intents.get(1)).toMatchObject({ status: 'REFUNDED', refunded_paisa: 10_000 });
    // Owed when asked, paid when the provider paid it.
    expect(ledger.post.mock.calls.map(([, transfer]) => transfer.businessKey)).toEqual([
      'refund-due:1',
      'refund-paid:1',
      'refund-due:2',
      'refund-paid:2',
    ]);
  });

  it('saves the refund before asking the provider, and undoes it when the provider refuses', async () => {
    const { service, provider, intents, ledger, log } = setup();
    await service.start(seatFare);
    await service.confirm(rider, 1);
    provider.refund.mockImplementationOnce(async (input: { refundId: number }): Promise<ProviderRefund> => {
      log.push(`provider refund ${input.refundId}`);
      return { status: 'FAILED', refundRef: null, message: 'Refund not allowed' };
    });
    const refused = await service.refund({ intentId: 1, amountPaisa: 5000, reason: 'Test', requestedBy: 1 });
    expect(log.indexOf('insert refund 1')).toBeLessThan(log.indexOf('provider refund 1'));
    expect(refused).toMatchObject({ status: 'FAILED', failureReason: 'Refund not allowed' });
    expect(intents.get(1)).toMatchObject({ status: 'SUCCEEDED', refunded_paisa: 0 });
    expect(ledger.reverse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      originalKey: 'refund-due:1',
      businessKey: 'refund-failed:1',
    }));
  });

  it('leaves a refund PENDING for the sweep when the provider does not answer', async () => {
    const { service, provider, refunds } = setup();
    await service.start(seatFare);
    await service.confirm(rider, 1);
    provider.refund.mockRejectedValueOnce(new Error('socket hang up'));
    expect(await service.refund({ intentId: 1, amountPaisa: 5000, reason: 'Test', requestedBy: 1 })).toMatchObject({
      status: 'PENDING',
    });
    // The sweep asks again with the same refund id, marked as a retry.
    expect(await service.retryRefund(refunds.get(1)!)).toMatchObject({ status: 'SUCCEEDED' });
    expect(provider.refund).toHaveBeenLastCalledWith(expect.objectContaining({ refundId: 1, retry: true, soleRefund: true }));
  });

  it('refunds a cancelled seat automatically, but only what the payment still holds', async () => {
    const held = vi.fn(async () => 10_000);
    const { service, provider } = setup({ heldFor: held });
    await service.start(seatFare);
    await service.confirm(rider, 1);
    expect(await service.refundHeldFare(4, 'Cancelled')).toMatchObject({ amountTk: 100, requestedBy: null });

    // A seat whose fare was shared out at drop-off holds nothing: no refund.
    const other = setup({ heldFor: vi.fn(async () => 0) });
    await other.service.start(seatFare);
    await other.service.confirm(rider, 1);
    expect(await other.service.refundHeldFare(4, 'Cancelled')).toBeNull();
    expect(other.provider.refund).not.toHaveBeenCalled();
    expect(provider.refund).toHaveBeenCalledTimes(1);
  });

  it('lets only the payer call a payment off: staff confirming just asks bKash', async () => {
    const { service, provider } = setup();
    await service.start(seatFare);
    const support: AuthUser = { id: 1, role: Role.SUPPORT, suspendedUntil: null };
    provider.complete.mockResolvedValueOnce({ status: 'PENDING', trxId: null, amountPaisa: null });
    expect(await service.confirm(support, 1, 'cancel')).toMatchObject({ status: 'PENDING' });
    expect(provider.getStatus).not.toHaveBeenCalled();
    // The payer's own "cancel" from the checkout closes it.
    expect(await service.confirm(rider, 1, 'cancel')).toMatchObject({ status: 'FAILED' });
  });

  it('tells the provider on a retry whether the payment has other refunds', async () => {
    const { service, provider, refunds } = setup();
    await service.start(seatFare);
    await service.confirm(rider, 1);
    provider.refund.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('timeout'));
    await service.refund({ intentId: 1, amountPaisa: 1000, reason: 'Late pickup', requestedBy: 1 });
    await service.refund({ intentId: 1, amountPaisa: 1000, reason: 'Late pickup', requestedBy: 1 });
    await service.retryRefund(refunds.get(1)!);
    expect(provider.refund).toHaveBeenLastCalledWith(expect.objectContaining({ refundId: 1, retry: true, soleRefund: false }));
  });

  it('records what an admin found for a refund bKash left unclear', async () => {
    const { service, provider, ledger, intents } = setup();
    await service.start(seatFare);
    await service.confirm(rider, 1);
    provider.refund
      .mockResolvedValueOnce({ status: 'PENDING', refundRef: null, message: 'unclear' })
      .mockResolvedValueOnce({ status: 'PENDING', refundRef: null, message: 'unclear' });
    await service.refund({ intentId: 1, amountPaisa: 3000, reason: 'Overcharged', requestedBy: 1 });
    await service.refund({ intentId: 1, amountPaisa: 2000, reason: 'Overcharged', requestedBy: 1 });
    expect(intents.get(1)!.refunded_paisa).toBe(5000);

    const paid = await service.resolveRefund(1, { status: 'SUCCEEDED', refundTrxId: 'BFR1', note: 'Seen in the portal' });
    expect(paid).toMatchObject({ status: 'SUCCEEDED' });
    expect(ledger.post).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ businessKey: 'refund-paid:1' }));

    // Never paid: the amount goes back to the payment and the refund owed is undone.
    expect(await service.resolveRefund(2, { status: 'FAILED', note: 'Not in the portal' })).toMatchObject({
      status: 'FAILED',
    });
    expect(intents.get(1)!.refunded_paisa).toBe(3000);
    expect(ledger.reverse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ originalKey: 'refund-due:2' }));

    await expect(service.resolveRefund(1, { status: 'FAILED', note: 'again' })).rejects.toThrow('already SUCCEEDED');
    await expect(service.resolveRefund(99, { status: 'FAILED', note: 'none' })).rejects.toThrow('Refund 99 not found');
  });

  it('gives a payment back when it went through after the driver took cash', async () => {
    const { service, intents } = setup();
    await service.start(seatFare);
    intents.get(1)!.settled_at = new Date(); // meanwhile the drop-off took the fare in cash
    const payment = await service.confirm(rider, 1);
    expect(payment.status).toBe('REFUNDED');
    expect(payment.refunds).toEqual([
      expect.objectContaining({ status: 'SUCCEEDED', reason: 'Paid by bKash after the fare was paid in cash' }),
    ]);
    expect(intents.get(1)!.refunded_paisa).toBe(10_000);
  });
});
