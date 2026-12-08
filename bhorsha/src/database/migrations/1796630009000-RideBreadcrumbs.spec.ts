import type { QueryRunner } from 'typeorm';
import { RideBreadcrumbs1796630009000 } from './1796630009000-RideBreadcrumbs.js';

describe('RideBreadcrumbs migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new RideBreadcrumbs1796630009000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql));
  };

  it('creates ride_breadcrumbs with plain lat/lng and an index on ride and time', async () => {
    const sql = (await run('up')).join('\n');
    expect(sql).toContain('CREATE TABLE ride_breadcrumbs');
    expect(sql).toMatch(/lat\s+numeric\(9,6\)/);
    expect(sql).toMatch(/recorded_at\s+timestamptz/);
    expect(sql).toContain('REFERENCES rides (id)');
    expect(sql).toContain('REFERENCES driver_profiles (user_id)');
    expect(sql).toContain('CREATE INDEX ix_ride_breadcrumbs_ride_time ON ride_breadcrumbs (ride_id, recorded_at)');
    expect(sql).not.toMatch(/geometry|geography|postgis/i);
  });

  it('down drops the table', async () => {
    expect(await run('down')).toEqual(['DROP TABLE IF EXISTS ride_breadcrumbs']);
  });

  it('has the timestamp of S9 in its name', () => {
    expect(new RideBreadcrumbs1796630009000().name).toBe('RideBreadcrumbs1796630009000');
  });
});
