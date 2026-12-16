import type { QueryRunner } from 'typeorm';
import { HeadingHome1796630015000 } from './1796630015000-HeadingHome.js';

describe('HeadingHome migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new HeadingHome1796630015000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('creates heading_home_sessions with one open use per driver', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE heading_home_sessions');
    expect(sql).toContain('REFERENCES driver_profiles (user_id) ON DELETE RESTRICT');
    expect(sql).toMatch(/uq_heading_home_sessions_one_open[\s\S]*WHERE ended_at IS NULL/);
    expect(sql).toContain('ix_heading_home_sessions_driver_day');
    expect(sql).toContain('trg_heading_home_sessions_updated_at');
  });

  it('down drops the table', async () => {
    expect(await run('down')).toContain('DROP TABLE IF EXISTS heading_home_sessions');
  });
});
