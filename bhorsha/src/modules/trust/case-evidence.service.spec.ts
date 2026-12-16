import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import type { AuditLogsService } from '../audit/audit-logs.service.js';
import { Role } from '../identity/entities/user.entity.js';
import { CaseEvidenceService } from './case-evidence.service.js';

const reporter: AuthUser = { id: 30, role: Role.RIDER, suspendedUntil: null };
const stranger: AuthUser = { id: 31, role: Role.DRIVER, suspendedUntil: null };
const officer: AuthUser = { id: 1, role: Role.SUPPORT, suspendedUntil: null };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const png = (originalname = 'meter photo.png') => ({ buffer: PNG, originalname, size: PNG.length });

function setup(opts: { status?: string; held?: number; found?: boolean } = {}) {
  const inserts: unknown[][] = [];
  const rowsFor = (sql: string, params: unknown[]): unknown[] => {
    if (sql.startsWith('SELECT id, reporter_id, status FROM support_cases')) {
      return opts.found === false ? [] : [{ id: 12, reporter_id: 30, status: opts.status ?? 'OPEN' }];
    }
    if (sql.startsWith('SELECT count(*)::int AS count FROM case_evidence')) return [{ count: opts.held ?? 0 }];
    if (sql.startsWith('INSERT INTO case_evidence')) {
      inserts.push(params);
      return [{ id: 5, case_id: 12, uploaded_by: params[1], caption: params[2], file_name: params[3], content_type: params[4],
        size_bytes: params[5], sha256: params[6], created_at: new Date() }];
    }
    if (sql.startsWith('SELECT content, content_type, file_name FROM case_evidence')) return [];
    if (sql.startsWith('SELECT id, case_id')) return [];
    throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
  };
  const query = vi.fn(async (sql: string, params: unknown[] = [], structured?: boolean) => {
    const result = rowsFor(sql.trim(), params);
    return structured ? { records: result } : result;
  });
  const runner = { connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(), release: vi.fn(), query };
  const record = vi.fn();
  const audit = { record } as unknown as AuditLogsService;
  return { service: new CaseEvidenceService({ createQueryRunner: () => runner, query } as unknown as DataSource, audit), inserts, record };
}

describe('CaseEvidenceService.add', () => {
  it('stores the reporter’s file with its real type, a safe name and its SHA-256', async () => {
    const { service, inserts } = setup();
    const view = await service.add(reporter, 12, { caption: 'The meter' }, png());
    expect(view).toMatchObject({ id: 5, case_id: 12, file_name: 'meter_photo.png', content_type: 'image/png', size_bytes: 9 });
    expect(view.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(inserts[0].slice(0, 3)).toEqual([12, 30, 'The meter']);
  });

  it('lets an officer add to any open case', async () => {
    const { service } = setup({ status: 'UNDER_REVIEW' });
    await expect(service.add(officer, 12, {}, png())).resolves.toMatchObject({ uploaded_by: 1 });
  });

  it.each([
    ['someone else', stranger, {}, png(), 'reporter or Support / Admin'],
    ['a closed case', reporter, { status: 'DISMISSED' }, png(), 'This case is DISMISSED'],
    ['a full case', reporter, { held: 10 }, png(), 'at most 10 files'],
    ['a missing case', reporter, { found: false }, png(), 'Case not found'],
    ['no file', reporter, {}, undefined, 'Attach the evidence as "file"'],
    ['a file that is not a picture or PDF', reporter, {}, { buffer: Buffer.from('MZ\x90'), size: 3 }, 'Only JPEG, PNG or PDF'],
    ['a file over 2 MB', reporter, {}, { buffer: PNG, size: 3 * 1024 * 1024 }, 'larger than 2 MB'],
  ])('refuses %s', async (_case, user, opts, file, message) => {
    const { service, inserts } = setup(opts);
    await expect(service.add(user, 12, {}, file)).rejects.toThrow(message);
    expect(inserts).toHaveLength(0);
  });
});

describe('CaseEvidenceService reads', () => {
  it('lists and downloads only for the reporter or staff', async () => {
    const { service } = setup();
    await expect(service.list(reporter, 12)).resolves.toEqual([]);
    await expect(service.list(stranger, 12)).rejects.toThrow('reporter or Support / Admin');
    await expect(service.file(officer, 12, 99)).rejects.toThrow('Evidence 99 not found on case 12');
  });

  it('the evidence pack is for Support / Admin only', async () => {
    const { service, record } = setup();
    await expect(service.pack(reporter, 12, { userId: 30 })).rejects.toThrow('Only Support / Admin can export an evidence pack');
    expect(record).not.toHaveBeenCalled();
  });
});
