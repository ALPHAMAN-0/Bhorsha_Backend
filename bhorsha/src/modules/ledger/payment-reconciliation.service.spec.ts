import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { PaymentProvider } from './providers/payment-provider.js';
import { dhakaDate, dhakaHour, PaymentReconciliationService } from './payment-reconciliation.service.js';

describe('Dhaka time for the nightly payment check', () => {
  it('reads the calendar day in Dhaka (UTC+6), not on the server', () => {
    expect(dhakaDate(Date.parse('2026-12-06T17:59:59Z'))).toBe('2026-12-06');
    expect(dhakaDate(Date.parse('2026-12-06T18:00:00Z'))).toBe('2026-12-07'); // midnight in Dhaka
  });

  it('reads the hour in Dhaka', () => {
    expect(dhakaHour(Date.parse('2026-12-06T19:59:00Z'))).toBe(1);
    expect(dhakaHour(Date.parse('2026-12-06T20:00:00Z'))).toBe(2); // 02:00: the check of the 6th can run
  });
});

/** The service with its database stubbed: which days are DONE, and what run() was asked. */
function nightlyService(doneDays: string[], settings: Record<string, string> = {}) {
  const dataSource = { query: vi.fn(async () => doneDays.map((day) => ({ day }))) };
  const config = { get: (key: string, fallback?: unknown) => settings[key] ?? fallback } as unknown as ConfigService;
  const service = new PaymentReconciliationService(
    dataSource as unknown as DataSource,
    {} as PaymentProvider,
    config,
  );
  const ran: string[] = [];
  const run = vi
    .spyOn(service, 'run')
    .mockImplementation(async (day: string) => {
      ran.push(day);
      return { status: 'DONE', date: day } as never;
    });
  return { service, ran, run, dataSource };
}

describe('the nightly payment check catches up', () => {
  afterEach(() => vi.useRealTimers());
  const at = (iso: string) => vi.useFakeTimers().setSystemTime(new Date(iso));

  it('does nothing before 02:00 in Dhaka', async () => {
    at('2026-12-06T19:59:00Z'); // 01:59 on the 7th in Dhaka
    const { service, run } = nightlyService([]);
    expect(await service.nightly()).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('checks only yesterday when everything before it is done', async () => {
    at('2026-12-06T20:00:00Z'); // 02:00 on the 7th
    const days = Array.from({ length: 14 }, (_, i) => dhakaDate(Date.parse('2026-12-06T20:00:00Z') - (i + 2) * 86_400_000));
    const { service, ran } = nightlyService(days);
    await service.nightly();
    expect(ran).toEqual(['2026-12-06']);
  });

  it('takes the missed days, oldest first, up to yesterday', async () => {
    at('2026-12-06T20:00:00Z');
    const { service, ran } = nightlyService(['2026-12-02', '2026-12-01'], { RECONCILE_CATCHUP_DAYS: '5' });
    await service.nightly();
    expect(ran).toEqual(['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  });

  it('goes back at most 14 days by default, and RECONCILE_CATCHUP_DAYS changes that', async () => {
    at('2026-12-06T20:00:00Z');
    const a = nightlyService([]);
    await a.service.nightly();
    expect(a.ran).toHaveLength(14);
    expect(a.ran[0]).toBe('2026-11-23');
    expect(a.ran.at(-1)).toBe('2026-12-06');
    const b = nightlyService([], { RECONCILE_CATCHUP_DAYS: '2' });
    await b.service.nightly();
    expect(b.ran).toEqual(['2026-12-05', '2026-12-06']);
  });

  it('stops at a failed day, so the next hour tries it again before later days', async () => {
    at('2026-12-06T20:00:00Z');
    const { service, run } = nightlyService(['2026-12-03'], { RECONCILE_CATCHUP_DAYS: '5' });
    run.mockImplementation(async (day: string) => ({ status: day === '2026-12-04' ? 'FAILED' : 'DONE', date: day }) as never);
    const runs = await service.nightly();
    expect(run.mock.calls.map((call) => call[0])).toEqual(['2026-12-02', '2026-12-04']);
    expect(runs?.at(-1)?.status).toBe('FAILED');
  });

  it('skips a day another instance is checking (run answers null) and goes on', async () => {
    at('2026-12-06T20:00:00Z');
    const { service, run } = nightlyService(['2026-12-04'], { RECONCILE_CATCHUP_DAYS: '2' });
    run.mockImplementation(async (day: string) => (day === '2026-12-05' ? null : ({ status: 'DONE', date: day } as never)));
    const runs = await service.nightly();
    expect(run.mock.calls.map((call) => call[0])).toEqual(['2026-12-05', '2026-12-06']);
    expect(runs).toHaveLength(1);
  });
});

describe('STUCK_REFUND threshold', () => {
  afterEach(() => vi.useRealTimers());

  async function stuckAfter(hoursOld: number, settings: Record<string, string> = {}) {
    const created = new Date(Date.now() - hoursOld * 3_600_000);
    const dataSource = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('GATEWAY_CLEARING')) return [{ expected: 1000, actual: 1000 }];
        if (sql.includes('FROM payment_intents') && sql.includes('created_at')) {
          return [{ id: 1, status: 'SUCCEEDED', amount_paisa: 1000, provider_ref: null, expires_at: new Date() }];
        }
        if (sql.includes('FROM payment_refunds')) {
          return [{ id: 7, payment_intent_id: 1, status: 'PENDING', amount_paisa: 500, created_at: created }];
        }
        if (sql.includes('FROM ledger_transfers')) return [{ business_key: 'payment:1', amount: 1000 }];
        return [];
      }),
    };
    const config = { get: (key: string, fallback?: unknown) => settings[key] ?? fallback } as unknown as ConfigService;
    const service = new PaymentReconciliationService(dataSource as unknown as DataSource, {} as PaymentProvider, config);
    const result = await (service as unknown as { check(day: string): Promise<{ mismatches: { type: string }[] }> }).check('2026-12-06');
    return result.mismatches.map((mismatch) => mismatch.type);
  }

  it('is 2 days by default, as the sweep retries for 2 days', async () => {
    expect(await stuckAfter(2)).toEqual([]); // one hour old is still the sweep's business
    expect(await stuckAfter(47)).toEqual([]);
    expect(await stuckAfter(49)).toEqual(['STUCK_REFUND']);
  });

  it('follows REFUND_STUCK_AFTER_HOURS', async () => {
    expect(await stuckAfter(5, { REFUND_STUCK_AFTER_HOURS: '4' })).toEqual(['STUCK_REFUND']);
    expect(await stuckAfter(3, { REFUND_STUCK_AFTER_HOURS: '4' })).toEqual([]);
  });
});
