import type { QueryRunner } from 'typeorm';
import { LIVE_RIDES_PREDICATE } from '../../modules/realtime/ops-live.service.js';
import { RealtimeIndexes1796630012000 } from './1796630012000-RealtimeIndexes.js';

describe('RealtimeIndexes migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new RealtimeIndexes1796630012000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql).replace(/\s+/g, ' ').trim());
  };

  it('has the timestamp 1796630012000 in its name', () => {
    expect(new RealtimeIndexes1796630012000().name).toBe('RealtimeIndexes1796630012000');
  });

  it('adds a partial index on live rides whose predicate is the one the ops snapshot query uses', async () => {
    const sql = (await run('up')).join('\n');
    expect(sql).toContain(`CREATE INDEX ix_rides_live ON rides (id DESC) WHERE ${LIVE_RIDES_PREDICATE}`);
  });

  it('adds a BRIN index on breadcrumb time and a btree on the driver', async () => {
    const sql = (await run('up')).join('\n');
    expect(sql).toContain('CREATE INDEX ix_ride_breadcrumbs_recorded_brin ON ride_breadcrumbs USING brin (recorded_at)');
    expect(sql).toContain('CREATE INDEX ix_ride_breadcrumbs_driver ON ride_breadcrumbs (driver_id)');
  });

  it('adds a partial index on the online drivers by position', async () => {
    const sql = (await run('up')).join('\n');
    expect(sql).toContain(
      "CREATE INDEX ix_driver_profiles_online_pos ON driver_profiles (last_lat, last_lng) WHERE status = 'ONLINE'",
    );
  });

  it('down drops every index it made', async () => {
    const sql = (await run('down')).join('\n');
    for (const name of ['ix_rides_live', 'ix_ride_breadcrumbs_recorded_brin', 'ix_ride_breadcrumbs_driver', 'ix_driver_profiles_online_pos']) {
      expect(sql).toContain(`DROP INDEX IF EXISTS ${name}`);
    }
  });
});
