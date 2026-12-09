import { BadRequestException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuditLogsService } from './audit-logs.service.js';
import {
  type CaseScope,
  type RequestLogEntry,
  RequestLogsService,
  requestIdRange,
  type Viewer,
} from './request-logs.service.js';

function entry(n: number): RequestLogEntry {
  return {
    requestId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    createdAt: new Date('2026-12-02T08:12:00Z'),
    userId: 3,
    method: 'POST',
    route: '/api/v1/rides',
    path: '/api/v1/rides',
    rideId: 47,
    status: 201,
    durationMs: 12,
    errorCode: null,
    errorMessage: null,
    ipAddress: '203.0.113.9',
    userAgent: 'Bhorsha/1.0',
  };
}

function setup(query: (sql: string, args?: unknown[]) => unknown = () => Promise.resolve([]), retention?: string) {
  const db = { query: vi.fn(query), manager: {} };
  const config = { get: vi.fn(() => retention) };
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const service = new RequestLogsService(
    db as unknown as DataSource,
    config as unknown as ConfigService,
    audit as unknown as AuditLogsService,
  );
  return { db, audit, service };
}

const support: Viewer = { id: 2, role: 'SUPPORT', requestId: '1b560729-d131-44e0-9533-d167af2c585a' };
const admin: Viewer = { id: 1, role: 'ADMIN' };

/** A database error with a PostgreSQL code, the way TypeORM throws it. */
const pgError = (code: string, message: string) => Object.assign(new Error(message), { driverError: { code } });

const inserts = (db: { query: ReturnType<typeof vi.fn> }) =>
  db.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO request_logs'));

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('RequestLogsService: saving', () => {
  it('saves queued requests about a second later, in one INSERT, in order', async () => {
    vi.useFakeTimers();
    const { db, service } = setup();
    service.record(entry(1));
    service.record(entry(2));
    expect(inserts(db)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(inserts(db)).toHaveLength(1);
    const args = inserts(db)[0][1] as unknown[][];
    expect(args).toHaveLength(13);
    expect(args[0]).toEqual([entry(1).requestId, entry(2).requestId]);
    expect(args[6]).toEqual([47, 47]); // ride_id
  });

  it('writes a full batch of 200 at once, without waiting', async () => {
    vi.useFakeTimers();
    const { db, service } = setup();
    for (let n = 0; n < 200; n += 1) {
      service.record(entry(n));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(inserts(db)).toHaveLength(1);
    expect((inserts(db)[0][1] as unknown[][])[0]).toHaveLength(200);
  });

  it('says how to fix a missing table instead of failing, and keeps trying', async () => {
    const missing = pgError('42P01', 'relation "request_logs" does not exist');
    const { db, service } = setup(() => Promise.reject(missing));
    service.record(entry(1));
    await service.flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pnpm migration:run'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 request log(s) were not saved'));
    service.record(entry(2));
    await service.flush();
    expect(inserts(db)).toHaveLength(2);
  });

  it('drops rows (with a warning) when 5,000 are already waiting for a stuck database', async () => {
    const { service } = setup(() => new Promise(() => undefined)); // never answers
    for (let n = 0; n < 5_200; n += 1) {
      service.record(entry(n)); // 200 leave in the stuck INSERT, 5,000 wait
    }
    expect(warn).not.toHaveBeenCalled();
    service.record(entry(5_200));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Too many request logs'));
  });

  it('saves what is still waiting when the app shuts down', async () => {
    const { db, service } = setup();
    service.record(entry(1));
    await service.beforeApplicationShutdown();
    expect(inserts(db)).toHaveLength(1);
  });

  it('does not hold a shutdown more than 5 seconds for a database that does not answer', async () => {
    vi.useFakeTimers();
    const { service } = setup(() => new Promise(() => undefined));
    service.record(entry(1));
    let done = false;
    void service.beforeApplicationShutdown().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it('loses only the row the database refuses, not the rest of its batch', async () => {
    const bad = { ...entry(7), errorMessage: 'refused' };
    const { db, service } = setup((sql, args) =>
      String(sql).includes('INSERT') && (args as unknown[][])[10].includes('refused')
        ? Promise.reject(pgError('22021', 'invalid byte sequence for encoding "UTF8": 0x00'))
        : Promise.resolve([]),
    );
    for (let n = 1; n <= 10; n += 1) {
      service.record(n === 7 ? bad : entry(n));
    }
    await service.flush();
    const saved = inserts(db)
      .filter(([, args]) => !(args as unknown[][])[10].includes('refused'))
      .flatMap(([, args]) => (args as unknown[][])[0]);
    expect(saved).toHaveLength(9);
    expect(saved).not.toContain(bad.requestId);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 request log(s) were not saved'));
  });

  it('drops a whole batch, without retrying, when the database itself fails', async () => {
    const { db, service } = setup(() => Promise.reject(pgError('57P01', 'terminating connection')));
    service.record(entry(1));
    service.record(entry(2));
    await service.flush();
    expect(inserts(db)).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('2 request log(s) were not saved'));
  });

  it('saves at most 120 requests without a user a minute, and always the logged-in ones', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T08:12:00Z'));
    const { db, service } = setup();
    const anonymous = (n: number) => ({ ...entry(n), userId: null });
    for (let n = 0; n < 121; n += 1) {
      service.record(anonymous(n));
    }
    service.record(entry(500)); // logged in
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('More than 120 requests without a user'));
    await service.flush();
    expect(inserts(db).flatMap(([, args]) => (args as unknown[][])[0])).toHaveLength(121);
    vi.setSystemTime(new Date('2026-12-02T08:13:00Z')); // a new minute
    service.record(anonymous(600));
    await service.flush();
    expect(inserts(db).flatMap(([, args]) => (args as unknown[][])[0])).toHaveLength(122);
  });

  it('deletes rows older than the retention period, chunk by chunk, skipping locked rows', async () => {
    const counts = [10_000, 10_000, 42];
    const { db, service } = setup(() => Promise.resolve([[], counts.shift()]), '30');
    await expect(service.deleteExpired()).resolves.toBe(20_042);
    expect(db.query).toHaveBeenCalledTimes(3);
    expect(db.query.mock.calls[0][1]).toEqual([30, 10_000]);
    expect(db.query.mock.calls[0][0]).toContain('FOR UPDATE SKIP LOCKED');
  });
});

describe('RequestLogsService: reading', () => {
  const row = (fields: Record<string, unknown>) => ({
    id: 1,
    request_id: 'x',
    created_at: new Date(),
    user_id: 3,
    user_name: 'Nusrat Jahan',
    user_role: 'RIDER',
    method: 'POST',
    route: '/api/v1/rides',
    path: '/api/v1/rides',
    ride_id: 47,
    status: 201,
    ...fields,
  });

  it('lists newest first, with the action in plain words before the method', async () => {
    const { db, service } = setup(() => Promise.resolve([row({})]));
    const [first] = await service.list({ userId: '3', errors: 'true', limit: '5' }, support);
    expect(Object.keys(first).indexOf('action')).toBe(Object.keys(first).indexOf('method') - 1);
    expect(first.action).toBe('Booked a ride');
    const [sql, args] = db.query.mock.calls[0];
    expect(sql).toContain('l.user_id = $1');
    expect(sql).toContain('l.status >= 400');
    expect(sql).toContain('ORDER BY l.id DESC');
    expect(args).toEqual([3, 5]);
  });

  it('shows the IP address and app to admins only, and puts every lookup in the audit trail', async () => {
    const { db, audit, service } = setup();
    await service.list({ userId: '3', limit: '5' }, support);
    expect(db.query.mock.calls[0][0]).not.toContain('ip_address');
    expect(audit.record).toHaveBeenCalledWith(
      db.manager,
      { userId: 2, requestId: support.requestId },
      'VIEW_REQUEST_LOGS',
      'request_logs',
      null,
      null,
      { userId: '3' },
    );
    await service.list({}, admin);
    expect(db.query.mock.calls[1][0]).toContain('l.ip_address, l.user_agent');
  });

  it('finds a request from the first 8 characters of its ID', async () => {
    const { db, service } = setup();
    await service.list({ requestId: '1B560729' }, support);
    expect(db.query.mock.calls[0][1]).toEqual([
      '1b560729-0000-0000-0000-000000000000',
      '1b560729-ffff-ffff-ffff-ffffffffffff',
      20,
    ]);
  });

  it('refuses filters it cannot use, before anything is read or audited', async () => {
    const { db, audit, service } = setup();
    for (const q of [
      { requestId: '1b56' },
      { requestId: 'not-hex-at-all' },
      { userId: '0' },
      { userId: '99999999999' },
      { rideId: 'abc' },
      { errors: 'yes' },
      { from: 'yesterday' },
      { cursor: '-1' },
      { limit: '101' },
    ]) {
      await expect(service.list(q, support)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(audit.record).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  const scope: CaseScope = {
    caseId: 112,
    reporterId: 3,
    subjectId: 5,
    rideId: 47,
    reportedAt: new Date('2026-12-02T09:05:00Z'),
  };

  it("shows a case's ride and the reporter's last 24 hours, oldest first, saying whose each row is", async () => {
    // The database answers newest first.
    const rows = [
      row({ id: 4, user_id: null }),
      row({ id: 3, user_id: 9, user_name: 'Rafi Ahmed' }),
      row({ id: 2, user_id: 5, user_name: 'Karim Mia', route: '/api/v1/rides/:id/accept' }),
      row({ id: 1, user_id: 3 }),
    ];
    const { db, service } = setup(() => Promise.resolve(rows));
    const result = await service.forCase(scope, {});
    expect(result.data.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(result.data.map((r) => r.party)).toEqual(['REPORTER', 'SUBJECT', 'OTHER', null]);
    expect(result.data[1]).toMatchObject({ action: 'Accepted the ride', user_name: 'Karim Mia' });
    expect(result.data[2]).toMatchObject({ user_id: 9, user_name: null, user_role: 'RIDER' }); // role, not name
    expect(result.meta).toMatchObject({ case_id: 112, ride_id: 47, all: false, limit: 200, more: false });
    expect(result.meta.reporter_since).toEqual(new Date('2026-12-01T09:05:00Z'));
    const [sql, args] = db.query.mock.calls[0];
    expect(sql).toContain(
      '(l.user_id = $1 AND l.created_at BETWEEN $2 AND $3 AND (l.ride_id IS NULL OR l.ride_id = $4)) OR l.ride_id = $4',
    );
    expect(sql).toContain("l.method NOT IN ('GET', 'HEAD') OR l.status >= 400");
    expect(sql).toContain('ORDER BY l.created_at DESC, l.id DESC');
    expect(args).toEqual([3, new Date('2026-12-01T09:05:00Z'), scope.reportedAt, 47, 201]);
  });

  it('keeps the newest rows when there are more than the limit, and shows them oldest first', async () => {
    const { service } = setup(() => Promise.resolve([row({ id: 30 }), row({ id: 20 }), row({ id: 10 })]));
    const result = await service.forCase(scope, { limit: '2' });
    expect(result.data.map((r) => r.id)).toEqual([20, 30]);
    expect(result.meta.more).toBe(true);
  });

  it('shows successful reads only with all=true, and reports when there is more', async () => {
    const { db, service } = setup(() => Promise.resolve([row({}), row({}), row({})]));
    const result = await service.forCase({ ...scope, rideId: null }, { all: 'true', limit: '2' });
    expect(result.data).toHaveLength(2);
    expect(result.meta.more).toBe(true);
    const [sql, args] = db.query.mock.calls[0];
    expect(sql).not.toContain('l.ride_id =');
    expect(sql).not.toContain('NOT IN');
    expect(args).toHaveLength(4);
    await expect(service.forCase(scope, { limit: '501' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.forCase(scope, { all: 'yes' })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('requestIdRange', () => {
  it('turns a whole ID into itself and a prefix into the range it covers', () => {
    const id = '1b560729-d131-44e0-9533-d167af2c585a';
    expect(requestIdRange(id)).toEqual([id, id]);
    expect(requestIdRange('1B560729D1')).toEqual([
      '1b560729-d100-0000-0000-000000000000',
      '1b560729-d1ff-ffff-ffff-ffffffffffff',
    ]);
  });
});
