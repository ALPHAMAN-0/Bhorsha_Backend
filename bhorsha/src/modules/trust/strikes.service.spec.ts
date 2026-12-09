import { BadRequestException, ConflictException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuditContext, AuditLogsService } from '../audit/audit-logs.service.js';
import type { Principal } from '../../common/guards/support-auth.js';
import { StrikesService } from './strikes.service.js';
import type { SuspensionsService } from './suspensions.service.js';

const NOW = new Date('2026-12-07T10:00:00Z');
const officer: Principal = { id: 2, role: 'SUPPORT' };
const ctx: AuditContext = { userId: 2, requestId: 'r-1' };

/** Strike 9, issued on 1 November: its 90 days end on 30 January. */
function setup(strike: Record<string, unknown> = {}) {
  const old = {
    id: 9,
    status: 'ACTIVE',
    reason: 'Overcharged a rider',
    issued_at: new Date('2026-11-01T10:00:00Z'),
    expires_at: new Date('2027-01-30T10:00:00Z'),
    ...strike,
  };
  const query = vi.fn((sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM strikes WHERE id=$1 FOR UPDATE')) {
      return [old];
    }
    if (sql.includes('UPDATE strikes')) {
      return [[{ ...old, reason: params[1], expires_at: params[2] }], 1];
    }
    return [];
  });
  const db = { transaction: (work: (m: { query: typeof query }) => unknown) => work({ query }) };
  const service = new StrikesService(
    db as unknown as DataSource,
    { record: vi.fn() } as unknown as AuditLogsService,
    {} as SuspensionsService,
  );
  const ran = (part: string) => query.mock.calls.some(([sql]) => sql.includes(part));
  return { service, ran };
}

describe('StrikesService.update', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shortens a strike, or sets it back to its full 90 days', async () => {
    const { service } = setup();

    await expect(
      service.update(officer, ctx, 9, { expiresAt: '2026-12-20T00:00:00Z' }),
    ).resolves.toMatchObject({ expires_at: new Date('2026-12-20T00:00:00Z') });
    await expect(
      service.update(officer, ctx, 9, { expiresAt: '2027-01-30T10:00:00.000Z' }),
    ).resolves.toMatchObject({ expires_at: new Date('2027-01-30T10:00:00Z') });
  });

  it('refuses to make a strike last longer than 90 days from its issue', async () => {
    const { service, ran } = setup();

    await expect(
      service.update(officer, ctx, 9, { expiresAt: '2099-01-01T00:00:00Z' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ran('UPDATE strikes')).toBe(false);
  });

  it('edits only the reason, whatever the stored expiry', async () => {
    // As now() + interval '90 days' gives it in a time zone with daylight saving: an hour over.
    const { service } = setup({ expires_at: new Date('2027-01-30T11:00:00Z') });

    await expect(service.update(officer, ctx, 9, { reason: 'Overcharged twice' })).resolves.toMatchObject({
      reason: 'Overcharged twice',
      expires_at: new Date('2027-01-30T11:00:00Z'),
    });
  });

  it('refuses to edit, and so bring back, a strike that has expired', async () => {
    const { service, ran } = setup({
      issued_at: new Date('2026-08-01T10:00:00Z'),
      expires_at: new Date('2026-10-30T10:00:00Z'),
    });

    await expect(
      service.update(officer, ctx, 9, { expiresAt: '2026-12-31T00:00:00Z' }),
    ).rejects.toThrow(new ConflictException('This strike has expired and can no longer be edited'));
    await expect(service.update(officer, ctx, 9, { reason: 'Typo fixed' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(ran('UPDATE strikes')).toBe(false);
  });
});
