import type { QueryRunner } from 'typeorm';
import { FloodReports1796630018000 } from './1796630018000-FloodReports.js';

describe('FloodReports migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new FloodReports1796630018000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('creates the reports with a 3-hour window and a recorded removal', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE flood_reports');
    expect(sql).toContain('ck_flood_reports_window CHECK (expires_at > created_at)');
    expect(sql).toContain('(removed_at IS NULL) = (removal_reason IS NULL)');
    expect(sql).toContain('trg_flood_reports_updated_at');
    expect(sql).toContain('COMMENT ON TABLE flood_reports');
  });

  it('allows one vote per person, from within 500 m', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE flood_votes');
    expect(sql).toContain("vote IN ('CONFIRM', 'DENY')");
    expect(sql).toContain('distance_m BETWEEN 0 AND 500');
    expect(sql).toContain('uq_flood_votes_one_per_user ON flood_votes (report_id, voter_id)');
  });

  it('down drops the votes first', async () => {
    const sql = await run('down');
    expect(sql.indexOf('DROP TABLE IF EXISTS flood_votes')).toBeLessThan(sql.indexOf('DROP TABLE IF EXISTS flood_reports'));
  });
});
