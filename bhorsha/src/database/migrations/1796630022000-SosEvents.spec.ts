import type { QueryRunner } from 'typeorm';
import { SosEvents1796630022000 } from './1796630022000-SosEvents.js';

describe('SosEvents migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new SosEvents1796630022000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('records each SOS with only the hash of its tracking link', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE sos_events');
    expect(sql).toContain('CONSTRAINT uq_sos_events_tracking_token UNIQUE (tracking_token_hash)');
    expect(sql).toContain("tracking_token_hash ~ '^[0-9a-f]{64}$'");
    expect(sql).toContain("sms_status IN ('PENDING', 'SENT', 'FAILED', 'NO_CONTACT')");
    expect(sql).toContain('(lat IS NULL) = (lng IS NULL)');
  });

  it('down drops the table', async () => {
    expect(await run('down')).toContain('DROP TABLE IF EXISTS sos_events');
  });
});
