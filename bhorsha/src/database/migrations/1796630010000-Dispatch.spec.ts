import type { QueryRunner } from 'typeorm';
import { Dispatch1796630010000 } from './1796630010000-Dispatch.js';

describe('Dispatch migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new Dispatch1796630010000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('up creates dispatch_attempts with one open offer per driver and the ride columns', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE dispatch_attempts');
    expect(sql).toContain("CHECK (mode IN ('SEQUENTIAL', 'WAVE'))");
    expect(sql).toContain("'OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'");
    expect(sql).toContain("uq_dispatch_attempts_one_open_per_driver ON dispatch_attempts (driver_id) WHERE status = 'OFFERED'");
    expect(sql).toContain('ADD COLUMN dispatch_status');
  });

  it('up lets a cancelled ride go back to REQUESTED, and down takes it away again', async () => {
    expect(await run('up')).toContain("'ACCEPTED>REQUESTED'");
    const down = await run('down');
    expect(down).not.toContain('>REQUESTED');
    expect(down).toContain('DROP TABLE IF EXISTS dispatch_attempts');
    expect(down).toContain('DROP COLUMN IF EXISTS dispatch_status');
  });

  it('only the up guard allows the driver reset', async () => {
    expect(await run('up')).toContain("OLD.status IN ('ACCEPTED', 'ARRIVED')");
    expect(await run('down')).not.toContain("OLD.status IN ('ACCEPTED', 'ARRIVED')");
  });

  it('has the timestamp of S10 in its name', () => {
    expect(new Dispatch1796630010000().name).toBe('Dispatch1796630010000');
  });
});
