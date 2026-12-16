import type { QueryRunner } from 'typeorm';
import { SharedMatching1796630017000 } from './1796630017000-SharedMatching.js';

describe('SharedMatching migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new SharedMatching1796630017000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('adds the booking and the match to join_requests, set together and only on rider requests', async () => {
    const sql = await run('up');
    expect(sql).toContain('ADD COLUMN booking_ride_id integer');
    expect(sql).toContain('ADD COLUMN match_info jsonb');
    expect(sql).toContain('REFERENCES rides (id) ON DELETE RESTRICT');
    expect(sql).toContain("(booking_ride_id IS NULL) = (match_info IS NULL)");
    expect(sql).toContain("initiated_by = 'RIDER'");
    expect(sql).toContain('ix_join_requests_booking');
  });

  it('down removes them', async () => {
    const sql = await run('down');
    expect(sql).toContain('DROP COLUMN IF EXISTS match_info');
    expect(sql).toContain('DROP COLUMN IF EXISTS booking_ride_id');
  });
});
