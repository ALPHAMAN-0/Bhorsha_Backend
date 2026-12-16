import type { QueryRunner } from 'typeorm';
import { WomenOnlySharing1796630023000 } from './1796630023000-WomenOnlySharing.js';

describe('WomenOnlySharing migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new WomenOnlySharing1796630023000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('adds the self-declared gender and the women-only flag', async () => {
    const sql = await run('up');
    expect(sql).toContain("ck_users_gender CHECK (gender IN ('FEMALE', 'MALE', 'OTHER'))");
    expect(sql).toContain('ck_rides_women_only_shared CHECK (NOT women_only OR is_shared)');
  });

  it('guards seats, the flag and the gender in the database', async () => {
    const sql = await run('up');
    expect(sql).toContain('BEFORE INSERT ON ride_passengers');
    expect(sql).toContain("CONSTRAINT = 'ck_ride_passengers_women_only'");
    expect(sql).toContain('BEFORE UPDATE OF women_only ON rides');
    expect(sql).toContain("CONSTRAINT = 'ck_rides_women_only'");
    expect(sql).toContain('BEFORE UPDATE OF gender ON users');
    expect(sql).toContain("CONSTRAINT = 'ck_users_gender_women_only'");
  });

  it('down removes all of it', async () => {
    const sql = await run('down');
    expect(sql).toContain('DROP FUNCTION IF EXISTS ride_passengers_women_only()');
    expect(sql).toContain('ALTER TABLE rides DROP COLUMN IF EXISTS women_only');
    expect(sql).toContain('ALTER TABLE users DROP COLUMN IF EXISTS gender');
  });
});
