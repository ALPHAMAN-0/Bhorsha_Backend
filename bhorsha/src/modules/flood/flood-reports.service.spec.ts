import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { FloodVote, type FloodReportRow } from './flood-report.js';
import { FloodReportsService } from './flood-reports.service.js';

const rider: AuthUser = { id: 30, role: Role.RIDER, suspendedUntil: null };
const driver: AuthUser = { id: 40, role: Role.DRIVER, suspendedUntil: null };
const admin: AuthUser = { id: 1, role: Role.ADMIN, suspendedUntil: null };
// 0.001 degrees of latitude is about 111 m.
const WATER = { lat: 23.78, lng: 90.41 };

const report = (over: Partial<FloodReportRow> = {}): FloodReportRow => ({
  id: 7,
  reporter_id: 12,
  lat: '23.780000',
  lng: '90.410000',
  note: null,
  trusted: false,
  expires_at: new Date(Date.now() + 2 * 3_600_000),
  removed_at: null,
  removed_by: null,
  removal_reason: null,
  created_at: new Date(Date.now() - 10 * 60_000),
  confirms: 1,
  denies: 0,
  ...over,
});

/** A fake database: answers by the start of the SQL, and records every statement. */
function setup(answers: { near?: unknown; trusted?: boolean; report?: FloodReportRow; suspended?: Date; reports?: FloodReportRow[] } = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const rowsFor = (sql: string, params: unknown[]): unknown[] => {
    calls.push({ sql, params });
    if (sql.startsWith('SELECT suspended_until')) return [{ suspended_until: answers.suspended ?? null }];
    if (sql.includes('pg_advisory_xact_lock')) return [{}];
    if (sql.includes('AS distance_m FROM flood_reports fr WHERE')) return answers.near ? [answers.near] : [];
    if (sql.includes('AS trusted')) return [{ trusted: answers.trusted ?? false }];
    if (sql.startsWith('INSERT INTO flood_reports')) {
      return [report({ id: 9, reporter_id: params[0] as number, trusted: params[4] as boolean, confirms: 0 })];
    }
    if (sql.includes('FOR SHARE OF fr') || sql.includes('FOR UPDATE OF fr')) return answers.report ? [answers.report] : [];
    if (sql.startsWith('INSERT INTO flood_votes')) return [];
    if (sql.startsWith('UPDATE flood_reports')) return [{ removed_at: new Date(), removed_by: params[1], removal_reason: params[2] }];
    if (sql.includes('fr.created_at <= $1')) return answers.reports ?? [];
    throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
  };
  const query = vi.fn(async (sql: string, params: unknown[] = [], structured?: boolean) => {
    const result = rowsFor(sql.trim(), params);
    return structured ? { records: result } : result;
  });
  const runner = { connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(), release: vi.fn(), query };
  const service = new FloodReportsService({ createQueryRunner: () => runner, query } as unknown as DataSource);
  return { service, calls };
}

describe('FloodReportsService.report', () => {
  it('a rider report waits for confirmations; a trusted driver report counts at once', async () => {
    const plain = setup();
    expect(await plain.service.report(rider, { ...WATER, note: 'Knee deep' })).toMatchObject({
      id: 9, confirmed: false, confirmations: 1, mine: true, trusted_reporter: false,
    });
    expect(plain.calls.some((c) => c.sql.includes('AS trusted'))).toBe(false); // riders are never trusted

    const trusted = setup({ trusted: true });
    expect(await trusted.service.report(driver, WATER)).toMatchObject({ confirmed: true, trusted_reporter: true });
    const check = trusted.calls.find((c) => c.sql.includes('AS trusted'))!;
    expect(check.params).toEqual([40, 100]);
  });

  it('refuses a second report within 100 m, and a suspended reporter', async () => {
    const { service } = setup({ near: { id: 3, distance_m: 40 } });
    await expect(service.report(rider, WATER)).rejects.toThrow('already reported 40 m from here: confirm that report instead');
    const suspended = setup({ suspended: new Date(Date.now() + 86_400_000) });
    await expect(suspended.service.report(rider, WATER)).rejects.toThrow('suspended');
  });
});

describe('FloodReportsService.vote', () => {
  const near = { lat: 23.781, lng: 90.41 }; // about 111 m north of the water

  it('counts a confirmation from within 500 m and answers the new count', async () => {
    const { service, calls } = setup({ report: report() });
    const view = await service.vote(rider, 7, { ...near, vote: FloodVote.CONFIRM });
    expect(view).toMatchObject({ confirmed: true, confirmations: 3, my_vote: 'CONFIRM', distance_m: 111 });
    const insert = calls.find((c) => c.sql.startsWith('INSERT INTO flood_votes'))!;
    expect(insert.params).toEqual([7, 30, 'CONFIRM', near.lat, near.lng, 111]);
  });

  it('a denial takes one away', async () => {
    const { service } = setup({ report: report({ confirms: 2 }) });
    expect(await service.vote(rider, 7, { ...near, vote: FloodVote.DENY })).toMatchObject({ confirmed: false, confirmations: 2, denials: 1 });
  });

  it.each([
    ['too far away', { report: report() }, { lat: 23.786, lng: 90.41 }, 'Only people within 500 m of the water can vote: you are 667 m away'],
    ['their own report', { report: report({ reporter_id: 30 }) }, near, 'You made this report'],
    ['after the first hour', { report: report({ created_at: new Date(Date.now() - 61 * 60_000) }) }, near, 'first 60 minutes'],
    ['an expired report', { report: report({ expires_at: new Date(Date.now() - 1000) }) }, near, 'has expired'],
    ['a removed report', { report: report({ removed_at: new Date() }) }, near, 'was removed'],
    ['a missing report', {}, near, 'Flood report 7 not found'],
  ])('refuses a vote on %s', async (_case, answers, at, message) => {
    const { service, calls } = setup(answers);
    await expect(service.vote(rider, 7, { ...at, vote: FloodVote.CONFIRM })).rejects.toThrow(message);
    expect(calls.some((c) => c.sql.startsWith('INSERT INTO flood_votes'))).toBe(false);
  });
});

describe('FloodReportsService.remove and confirmedAt', () => {
  it('removes a live report once, with the reason', async () => {
    const { service } = setup({ report: report() });
    expect(await service.remove(admin, 7, { reason: 'Dry road' })).toMatchObject({ active: false, removed_by: 1, removal_reason: 'Dry road' });
    const again = setup({ report: report({ removed_at: new Date() }) });
    await expect(again.service.remove(admin, 7, { reason: 'Dry road' })).rejects.toThrow('already removed');
  });

  it('only confirmed reports become hazards', async () => {
    const { service } = setup({ reports: [report({ id: 1, confirms: 1 }), report({ id: 2, confirms: 2 }), report({ id: 3, trusted: true })] });
    expect((await service.confirmedAt(new Date())).map((r) => r.id)).toEqual([2, 3]);
  });
});
