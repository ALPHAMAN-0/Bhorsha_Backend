import type { QueryRunner } from 'typeorm';
import { RideMessages1796630021000 } from './1796630021000-RideMessages.js';

describe('RideMessages migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new RideMessages1796630021000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('keeps one thread per seat, append-only', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE ride_messages');
    expect(sql).toContain('REFERENCES rides (id) ON DELETE RESTRICT');
    expect(sql).toContain('ix_ride_messages_thread ON ride_messages (ride_id, rider_id, id)');
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON ride_messages');
    expect(sql).toContain('forbid_update_delete()');
  });

  it('down drops the table', async () => {
    expect(await run('down')).toContain('DROP TABLE IF EXISTS ride_messages');
  });
});
