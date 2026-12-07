import {
  BadRequestException,
  type BeforeApplicationShutdown,
  Injectable,
  Logger,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { setTimeout as sleep } from 'node:timers/promises';
import { DataSource } from 'typeorm';
import { limitOf } from '../../common/input.js';
import { AuditLogsService } from './audit-logs.service.js';
import { actionOf } from './request-actions.js';

/** One row of request_logs, as RequestLogMiddleware describes a finished request. */
export interface RequestLogEntry {
  requestId: string;
  createdAt: Date;
  userId: number | null;
  method: string;
  route: string | null;
  path: string;
  rideId: number | null;
  status: number;
  durationMs: number;
  errorCode: string | null;
  errorMessage: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}

/** What a case's activity covers: its ride, its reporter and the person reported. */
export interface CaseScope {
  caseId: number;
  reporterId: number;
  subjectId: number | null;
  rideId: number | null;
  reportedAt: Date;
}

/** Who a row of a case's activity belongs to. */
export type Party = 'REPORTER' | 'SUBJECT' | 'OTHER';

/** The officer reading GET /request-logs. */
export interface Viewer {
  id: number;
  role: string;
  requestId?: string;
}

/** Rows per INSERT; the most rows that wait in memory (more are dropped, with a warning). */
const BATCH_SIZE = 200;
const MAX_WAITING = 5_000;
/** A request is saved at most this long after it finished. */
const FLUSH_AFTER_MS = 1_000;
const WARN_EVERY_MS = 60_000;
const DEFAULT_RETENTION_DAYS = 90;
/**
 * Rows saved per minute for requests without a user (before login, a refused token, an unknown
 * address). The rest of that minute is dropped, so traffic from outside cannot fill the table.
 */
const ANONYMOUS_PER_MINUTE = 120;
/** How long a shutdown waits for the last rows to be saved. */
const SHUTDOWN_WAIT_MS = 5_000;
const FIRST_CLEANUP_AFTER_MS = 60_000;
const CLEANUP_EVERY_MS = 6 * 60 * 60_000;
const DELETE_CHUNK = 10_000;
/** A pause between two deleted chunks, so a small database keeps up with the app's own queries. */
const DELETE_PAUSE_MS = 200;
/** A case's activity includes what the reporter did in this long before reporting. */
const BEFORE_REPORT_MS = 24 * 60 * 60_000;
const CASE_LIMIT_DEFAULT = 200;
const CASE_LIMIT_MAX = 500;
const INT_MAX = 2_147_483_647;

const COLUMNS = `l.id, l.request_id, l.created_at, l.user_id, u.full_name AS user_name, u.role AS user_role,
  l.method, l.route, l.path, l.ride_id, l.status, l.error_code, l.error_message, l.duration_ms`;
const FROM = 'FROM request_logs l LEFT JOIN users u ON u.id = l.user_id';

/**
 * Owns request_logs: one row per API request (RequestLogMiddleware). Rows are saved in
 * batches, about a second after the request, so logging never slows a request down or
 * fails it. If the database is slow or the table is missing, rows are dropped with a
 * warning instead. Rows older than REQUEST_LOG_RETENTION_DAYS (90) are deleted.
 *
 * Requests without a user are saved up to ANONYMOUS_PER_MINUTE a minute. The real protection
 * against a flood is a rate limit in front of the API; this only keeps the table bounded.
 */
@Injectable()
export class RequestLogsService implements OnModuleInit, BeforeApplicationShutdown {
  private readonly logger = new Logger('RequestLogs');
  private readonly retentionDays: number;
  private waiting: RequestLogEntry[] = [];
  private flushing: Promise<void> | null = null;
  private flushTimer: NodeJS.Timeout | undefined;
  private cleanupTimers: NodeJS.Timeout[] = [];
  private dropped = 0;
  private lastWarning = Number.NEGATIVE_INFINITY;
  private anonymousMinute = 0;
  private anonymousSaved = 0;

  constructor(
    private readonly db: DataSource,
    config: ConfigService,
    private readonly audit: AuditLogsService,
  ) {
    // The environment check allows only whole numbers; anything else keeps the default.
    const days = Number(config.get<string>('REQUEST_LOG_RETENTION_DAYS') || DEFAULT_RETENTION_DAYS);
    this.retentionDays = Number.isSafeInteger(days) && days >= 0 ? days : DEFAULT_RETENTION_DAYS;
  }

  onModuleInit(): void {
    if (this.retentionDays <= 0) {
      return; // 0 = keep every row
    }
    const cleanup = (): void => {
      this.deleteExpired().catch((error: unknown) => {
        this.warn(`Could not delete old request logs: ${reasonOf(error)}`);
      });
    };
    this.cleanupTimers.push(
      setTimeout(cleanup, FIRST_CLEANUP_AFTER_MS).unref(),
      setInterval(cleanup, CLEANUP_EVERY_MS).unref(),
    );
  }

  /** Saves the rows still waiting before the database connection closes (5 seconds at most). */
  async beforeApplicationShutdown(): Promise<void> {
    for (const timer of this.cleanupTimers) {
      clearTimeout(timer);
    }
    this.cleanupTimers = [];
    let timer: NodeJS.Timeout | undefined;
    const givenUp = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SHUTDOWN_WAIT_MS);
    });
    await Promise.race([this.flush(), givenUp]);
    clearTimeout(timer);
  }

  /** Queues one finished request. Never throws and never waits for the database. */
  record(entry: RequestLogEntry): void {
    if (entry.userId === null && !this.anonymousAllowed()) {
      this.dropped += 1;
      this.warn(`More than ${ANONYMOUS_PER_MINUTE} requests without a user in a minute: the rest of it is not saved.`);
      return;
    }
    if (this.waiting.length >= MAX_WAITING) {
      this.dropped += 1;
      this.warn('Too many request logs are waiting for the database.');
      return;
    }
    this.waiting.push(entry);
    if (this.waiting.length >= BATCH_SIZE) {
      void this.flush();
    }
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      void this.flush();
    }, FLUSH_AFTER_MS).unref();
  }

  /** Writes every waiting row now. One flush runs at a time, so rows go in arrival order. */
  flush(): Promise<void> {
    this.flushing ??= this.drain().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /**
   * Every request, newest first (GET /request-logs). The client's IP address and app (user
   * agent) are shown to admins only. Each lookup goes to audit_logs as VIEW_REQUEST_LOGS with
   * the filters used, so who looked at whose activity stays on record.
   */
  async list(q: Record<string, unknown>, viewer: Viewer): Promise<Record<string, unknown>[]> {
    const args: unknown[] = [];
    const where: string[] = [];
    const param = (value: unknown): string => {
      args.push(value);
      return `$${args.length}`;
    };
    if (q.requestId !== undefined) {
      const [low, high] = requestIdRange(q.requestId);
      where.push(`l.request_id BETWEEN ${param(low)}::uuid AND ${param(high)}::uuid`);
    }
    if (q.userId !== undefined) {
      where.push(`l.user_id = ${param(intId(q.userId, 'userId'))}`);
    }
    if (q.rideId !== undefined) {
      where.push(`l.ride_id = ${param(intId(q.rideId, 'rideId'))}`);
    }
    if (flag(q.errors, 'errors')) {
      where.push('l.status >= 400');
    }
    if (q.from !== undefined) {
      where.push(`l.created_at >= ${param(dateOf(q.from, 'from'))}`);
    }
    if (q.to !== undefined) {
      where.push(`l.created_at <= ${param(dateOf(q.to, 'to'))}`);
    }
    if (q.cursor !== undefined) {
      where.push(`l.id < ${param(cursorOf(q.cursor))}`);
    }
    const limit = param(limitOf(q.limit));
    await this.audit.record(
      this.db.manager,
      { userId: viewer.id, requestId: viewer.requestId },
      'VIEW_REQUEST_LOGS',
      'request_logs',
      null,
      null,
      lookedFor(q),
    );
    const network = viewer.role === 'ADMIN' ? ', l.ip_address, l.user_agent' : '';
    const rows: Record<string, unknown>[] = await this.db.query(
      `SELECT ${COLUMNS}${network} ${FROM}
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY l.id DESC LIMIT ${limit}`,
      args,
    );
    return rows.map((row) => explained(row));
  }

  /**
   * What happened in the app around a case (GET /cases/:id/logs), oldest first: every request
   * about its ride by a logged-in user, and what the reporter did in the 24 hours before
   * reporting (except on their other rides). Successful reads (the app polling a ride, for
   * example) only with all=true. With more rows than the limit, the newest are kept: the story
   * up to the report. The reported person's other activity is not shown: it is not part of the
   * case, and other people on the ride show with their role only, not their name.
   */
  async forCase(scope: CaseScope, q: Record<string, unknown>) {
    const all = flag(q.all, 'all');
    const limit = q.limit === undefined ? CASE_LIMIT_DEFAULT : limitOf(q.limit, CASE_LIMIT_MAX);
    const since = new Date(scope.reportedAt.getTime() - BEFORE_REPORT_MS);

    const args: unknown[] = [scope.reporterId, since, scope.reportedAt];
    let about = 'l.user_id = $1 AND l.created_at BETWEEN $2 AND $3';
    if (scope.rideId !== null) {
      args.push(scope.rideId);
      about = `(${about} AND (l.ride_id IS NULL OR l.ride_id = $4)) OR l.ride_id = $4`;
    }
    args.push(limit + 1);
    const newestFirst: Record<string, unknown>[] = await this.db.query(
      `SELECT ${COLUMNS} ${FROM}
       WHERE (${about})
       ${all ? '' : `AND (l.method NOT IN ('GET', 'HEAD') OR l.status >= 400)`}
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT $${args.length}`,
      args,
    );
    return {
      data: newestFirst
        .slice(0, limit)
        .reverse()
        .map((row) => {
          const party = partyOf(row.user_id, scope);
          return explained(party === 'OTHER' ? { ...row, user_name: null } : row, party);
        }),
      meta: {
        case_id: scope.caseId,
        ride_id: scope.rideId,
        reporter_since: since,
        reported_at: scope.reportedAt,
        all,
        limit,
        more: newestFirst.length > limit, // older activity that is not shown
      },
    };
  }

  /**
   * Deletes the rows older than the retention period, in chunks with a pause between them.
   * SKIP LOCKED: two instances of the API share the work instead of waiting on each other.
   * Returns how many.
   */
  async deleteExpired(): Promise<number> {
    let total = 0;
    for (;;) {
      const [, deleted] = (await this.db.query(
        `DELETE FROM request_logs WHERE id IN (
           SELECT id FROM request_logs WHERE created_at < now() - make_interval(days => $1)
           LIMIT $2 FOR UPDATE SKIP LOCKED)`,
        [this.retentionDays, DELETE_CHUNK],
      )) as [unknown[], number];
      total += deleted;
      if (deleted < DELETE_CHUNK) {
        return total;
      }
      await sleep(DELETE_PAUSE_MS);
    }
  }

  /** Counts a request without a user against this minute's allowance. */
  private anonymousAllowed(): boolean {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== this.anonymousMinute) {
      this.anonymousMinute = minute;
      this.anonymousSaved = 0;
    }
    this.anonymousSaved += 1;
    return this.anonymousSaved <= ANONYMOUS_PER_MINUTE;
  }

  private async drain(): Promise<void> {
    while (this.waiting.length > 0) {
      const batch = this.waiting.splice(0, BATCH_SIZE);
      try {
        await this.save(batch);
      } catch (error) {
        this.dropped += batch.length;
        this.warn(
          (error as { driverError?: { code?: string } }).driverError?.code === '42P01'
            ? 'The request_logs table is missing: run `pnpm migration:run`.'
            : `Could not save request logs: ${reasonOf(error)}`,
        );
      }
    }
  }

  /**
   * Inserts a batch. When the database refuses the data itself (one bad row), it inserts the
   * two halves instead, so a bad row costs only that row, not the whole batch.
   */
  private async save(batch: RequestLogEntry[]): Promise<void> {
    try {
      await this.insert(batch);
    } catch (error) {
      if (!refusedData(error)) {
        throw error; // the database is down or the table is missing: drain() reports the batch
      }
      if (batch.length === 1) {
        this.dropped += 1;
        this.warn(`The database refused a request log: ${reasonOf(error)}`);
        return;
      }
      const half = Math.ceil(batch.length / 2);
      await this.save(batch.slice(0, half));
      await this.save(batch.slice(half));
    }
  }

  private async insert(batch: RequestLogEntry[]): Promise<void> {
    const column = <K extends keyof RequestLogEntry>(key: K) => batch.map((entry) => entry[key]);
    await this.db.query(
      `INSERT INTO request_logs (request_id, created_at, user_id, method, route, path, ride_id, status,
         duration_ms, error_code, error_message, ip_address, user_agent)
       SELECT * FROM unnest($1::uuid[], $2::timestamptz[], $3::int[], $4::varchar[], $5::varchar[],
         $6::varchar[], $7::int[], $8::smallint[], $9::int[], $10::varchar[], $11::varchar[], $12::inet[],
         $13::varchar[])`,
      [
        column('requestId'),
        column('createdAt'),
        column('userId'),
        column('method'),
        column('route'),
        column('path'),
        column('rideId'),
        column('status'),
        column('durationMs'),
        column('errorCode'),
        column('errorMessage'),
        column('ipAddress'),
        column('userAgent'),
      ],
    );
  }

  /** At most one warning a minute, with how many rows were lost since the last one. */
  private warn(message: string): void {
    const now = Date.now();
    if (now - this.lastWarning < WARN_EVERY_MS) {
      return;
    }
    this.lastWarning = now;
    const lost = this.dropped;
    this.dropped = 0;
    this.logger.warn(lost > 0 ? `${message} ${lost} request log(s) were not saved.` : message);
  }
}

/** A row with its action in plain words (and, on a case, whose it is), placed before the method. */
function explained(row: Record<string, unknown>, party?: Party | null): Record<string, unknown> {
  const entries = Object.entries(row);
  const added: [string, unknown][] = [['action', actionOf(String(row.method), (row.route as string | null) ?? null)]];
  if (party !== undefined) {
    added.unshift(['party', party]);
  }
  entries.splice(entries.findIndex(([key]) => key === 'method'), 0, ...added);
  return Object.fromEntries(entries);
}

/** The filters of a GET /request-logs lookup, for its audit_logs entry. */
function lookedFor(q: Record<string, unknown>): Record<string, unknown> {
  const keys = ['requestId', 'userId', 'rideId', 'errors', 'from', 'to', 'cursor'];
  return Object.fromEntries(keys.filter((key) => q[key] !== undefined).map((key) => [key, q[key]]));
}

/** SQLSTATE class 22 (data exception) or 23 (constraint violation): a row, not the database. */
function refusedData(error: unknown): boolean {
  const code = (error as { driverError?: { code?: unknown } }).driverError?.code;
  return typeof code === 'string' && (code.startsWith('22') || code.startsWith('23'));
}

function partyOf(userId: unknown, scope: CaseScope): Party | null {
  if (userId === null || userId === undefined) {
    return null; // not logged in
  }
  if (userId === scope.reporterId) {
    return 'REPORTER';
  }
  return userId === scope.subjectId ? 'SUBJECT' : 'OTHER';
}

/** A whole request ID, or the first 8+ characters a user read out, as the range of IDs it can be. */
export function requestIdRange(value: unknown): [string, string] {
  const hex = typeof value === 'string' ? value.trim().toLowerCase().replaceAll('-', '') : '';
  if (!/^[0-9a-f]{8,32}$/.test(hex)) {
    throw new BadRequestException('requestId must be a request ID, or at least its first 8 characters');
  }
  const uuid = (h: string): string =>
    `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  return [uuid(hex.padEnd(32, '0')), uuid(hex.padEnd(32, 'f'))];
}

function intId(value: unknown, field: string): number {
  const n = typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : Number.NaN;
  if (!(n >= 1 && n <= INT_MAX)) {
    throw new BadRequestException(`${field} must be a positive integer`);
  }
  return n;
}

function flag(value: unknown, field: string): boolean {
  if (value === undefined || value === 'false') {
    return false;
  }
  if (value === 'true') {
    return true;
  }
  throw new BadRequestException(`${field} must be true or false`);
}

function dateOf(value: unknown, field: string): Date {
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`${field} must be an ISO date or date-time`);
  }
  return date;
}

function cursorOf(value: unknown): string {
  const raw = String(value);
  if (!/^\d{1,19}$/.test(raw) || BigInt(raw) < 1n || BigInt(raw) > 9_223_372_036_854_775_807n) {
    throw new BadRequestException('cursor must be the id of a row you got');
  }
  return raw;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
