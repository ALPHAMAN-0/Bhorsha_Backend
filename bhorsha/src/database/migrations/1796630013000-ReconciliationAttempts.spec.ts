import type { QueryRunner } from 'typeorm';
import { ReconciliationAttempts1796630013000 } from './1796630013000-ReconciliationAttempts.js';

describe('ReconciliationAttempts migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new ReconciliationAttempts1796630013000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('adds an attempts counter that starts at 1', async () => {
    const sql = await run('up');
    expect(sql).toContain('ADD COLUMN attempts integer NOT NULL DEFAULT 1');
    expect(sql).toContain('CHECK (attempts >= 1)');
  });

  it('down drops it', async () => {
    expect(await run('down')).toContain('DROP COLUMN IF EXISTS attempts');
  });
});
