import type { QueryRunner } from 'typeorm';
import { DriverDocuments1796630014000 } from './1796630014000-DriverDocuments.js';

describe('DriverDocuments migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new DriverDocuments1796630014000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('creates driver_documents with its keys, checks and trigger', async () => {
    const sql = await run('up');
    expect(sql).toContain('CREATE TABLE driver_documents');
    expect(sql).toContain('CONSTRAINT pk_driver_documents PRIMARY KEY (id)');
    expect(sql).toContain('REFERENCES driver_profiles (user_id) ON DELETE RESTRICT');
    expect(sql).toContain('REFERENCES vehicles (id) ON DELETE RESTRICT');
    expect(sql).toContain('size_bytes BETWEEN 1 AND 2097152');
    expect(sql).toContain('trg_driver_documents_updated_at');
    expect(sql).toContain('COMMENT ON TABLE driver_documents');
  });

  it('allows one PENDING and one APPROVED copy per paper', async () => {
    const sql = await run('up');
    expect(sql).toMatch(/uq_driver_documents_one_pending[\s\S]*WHERE status = 'PENDING'/);
    expect(sql).toMatch(/uq_driver_documents_one_approved[\s\S]*WHERE status = 'APPROVED'/);
  });

  it('down drops the table', async () => {
    expect(await run('down')).toContain('DROP TABLE IF EXISTS driver_documents');
  });
});
