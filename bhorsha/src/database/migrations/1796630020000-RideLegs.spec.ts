import type { QueryRunner } from 'typeorm';
import { RideLegs1796630020000 } from './1796630020000-RideLegs.js';

describe('RideLegs migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new RideLegs1796630020000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('numbers the legs of a ride and keeps at most one of them open', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE ride_legs');
    expect(sql).toContain('REFERENCES rides (id) ON DELETE RESTRICT');
    expect(sql).toContain('CONSTRAINT uq_ride_legs_ride_leg UNIQUE (ride_id, leg_no)');
    expect(sql).toContain('CREATE UNIQUE INDEX uq_ride_legs_one_open ON ride_legs (ride_id) WHERE broke_down_at IS NULL');
  });

  it('records a breakdown as a time and a point together, once', async () => {
    const sql = await run('up');
    expect(sql).toContain('(broke_down_at IS NULL) = (breakdown_lat IS NULL)');
    expect(sql).toContain('OLD.broke_down_at IS NOT NULL');
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON ride_legs');
    expect(sql).toContain("CONSTRAINT = 'ck_ride_legs_frozen'");
  });

  it('down drops the table and its guard', async () => {
    const sql = await run('down');
    expect(sql).toContain('DROP TABLE IF EXISTS ride_legs');
    expect(sql).toContain('DROP FUNCTION IF EXISTS ride_legs_guard()');
  });
});
