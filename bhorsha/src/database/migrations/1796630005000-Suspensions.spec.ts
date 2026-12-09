import type { QueryRunner } from 'typeorm';
import { Suspensions1796630005000 } from './1796630005000-Suspensions.js';

describe('Suspensions migration down', () => {
  it('resets users.suspended_until before the tables are dropped', async () => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new Suspensions1796630005000().down({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map(([text]) => String(text));

    const reset = sql.findIndex((text) => text.includes('UPDATE users'));
    const dropped = sql.findIndex((text) => text.includes('DROP TABLE IF EXISTS suspensions'));
    expect(reset).toBeGreaterThanOrEqual(0);
    expect(reset).toBeLessThan(dropped);
    expect(sql[reset]).toContain('min(x.previous_until)');
    expect(sql[reset]).toContain('x.lifted_at IS NULL');
  });
});
