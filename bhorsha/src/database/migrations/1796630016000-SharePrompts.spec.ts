import type { QueryRunner } from 'typeorm';
import { SharePrompts1796630016000 } from './1796630016000-SharePrompts.js';

describe('SharePrompts migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new SharePrompts1796630016000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('creates share_prompts: one per ride, a lower shared fare, answered or pending', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE share_prompts');
    expect(sql).toContain('CONSTRAINT uq_share_prompts_ride UNIQUE (ride_id)');
    expect(sql).toContain('shared_fare_paisa < solo_fare_paisa');
    expect(sql).toContain("(status = 'PENDING') = (responded_at IS NULL)");
    expect(sql).toContain('trg_share_prompts_updated_at');
  });

  it('down drops the table', async () => {
    expect(await run('down')).toContain('DROP TABLE IF EXISTS share_prompts');
  });
});
