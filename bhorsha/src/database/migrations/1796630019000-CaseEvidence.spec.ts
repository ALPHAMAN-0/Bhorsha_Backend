import type { QueryRunner } from 'typeorm';
import { CaseEvidence1796630019000 } from './1796630019000-CaseEvidence.js';

describe('CaseEvidence migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new CaseEvidence1796630019000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('keeps evidence append-only, with its hash and a checked size and type', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE case_evidence');
    expect(sql).toContain('REFERENCES support_cases (id) ON DELETE RESTRICT');
    expect(sql).toContain("content_type IN ('image/jpeg', 'image/png', 'application/pdf')");
    expect(sql).toContain('octet_length(content) = size_bytes');
    expect(sql).toContain("sha256 ~ '^[0-9a-f]{64}$'");
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON case_evidence');
    expect(sql).toContain('forbid_update_delete()');
  });

  it('down drops the table', async () => {
    expect(await run('down')).toContain('DROP TABLE IF EXISTS case_evidence');
  });
});
