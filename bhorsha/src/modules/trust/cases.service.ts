
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import {
  AuditLogsService,
  type AuditContext,
} from '../audit/audit-logs.service.js';
import { RequestLogsService } from '../audit/request-logs.service.js';
import {
  type Principal,
  ownOrOfficer,
  officer,
} from '../../common/guards/support-auth.js';
import {
  positiveId,
  optionalId,
  nonempty,
  oneOf,
  tkAsPaisa,
  limitOf,
  jsonBody,
} from '../../common/input.js';
import { paisaToTk } from '../../common/money.js';
import {
  CaseType,
  CaseStatus,
} from './entities/support-case.entity.js';
import { lockCase } from './locks.js';

const types = Object.values(CaseType);
const statuses = Object.values(CaseStatus);

/**
 * Who a case can be assigned to: an active support officer or admin, never a rider or driver.
 * The current assignee sent back unchanged (a whole form) stays, as when assignedTo is left out.
 */
async function assigneeOf(m: EntityManager, value: unknown, current: number | null): Promise<number> {
  const id = positiveId(value, 'assignedTo');
  if (id === current) {
    return id;
  }
  const [row] = await m.query(
    `SELECT id FROM users WHERE id = $1 AND role IN ('SUPPORT', 'ADMIN') AND is_active`,
    [id],
  );
  if (!row) {
    throw new BadRequestException('assignedTo must be an active support officer or admin');
  }
  return id;
}

/**
 * A support case as the API shows it: the database's amount_claimed_paisa becomes amount_claimed_tk
 * (same position in the row). Audit logs keep the raw database row.
 */
function caseView(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) =>
      key === 'amount_claimed_paisa'
        ? ['amount_claimed_tk', value === null ? null : paisaToTk(value as string)]
        : [key, value],
    ),
  );
}

@Injectable()
export class CasesService {
  constructor(
    private readonly db: DataSource,
    private readonly audit: AuditLogsService,
    private readonly requestLogs: RequestLogsService,
  ) {}

  async create(
    u: Principal,
    ctx: AuditContext,
    rawBody: unknown,
  ) {
    const body = jsonBody(rawBody, ['type', 'description', 'subjectId', 'rideId', 'amountClaimedTk']);
    const type = oneOf(body.type, types, 'type');
    const description = nonempty(body.description, 'description');
    const subjectId = optionalId(body.subjectId, 'subjectId');
    const rideId = optionalId(body.rideId, 'rideId');
    const amount = tkAsPaisa(body.amountClaimedTk);

    if (subjectId === u.id) {
      throw new BadRequestException('Cannot report yourself');
    }

    if (type === 'OVERCHARGE' && amount === null) {
      throw new BadRequestException(
        'Overcharge needs amountClaimedTk',
      );
    }

    if (type !== 'OVERCHARGE' && amount !== null) {
      throw new BadRequestException('Amount only for OVERCHARGE');
    }

    return this.db.transaction(async (m) => {
      const [row] = await m.query(
        `INSERT INTO support_cases
        (type, reporter_id, subject_id, ride_id, description, amount_claimed_paisa)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING *`,
        [type, u.id, subjectId, rideId, description, amount],
      );

      await this.audit.record(
        m,
        ctx,
        'CASE_CREATED',
        'support_cases',
        row.id,
        null,
        row,
      );

      return caseView(row);
    });
  }

  async list(q: Record<string, unknown>) {
    const args: unknown[] = [];
    let where = '';

    if (q.status !== undefined) {
      args.push(oneOf(q.status, statuses, 'status'));
      where = 'WHERE status=$1';
    }

    args.push(limitOf(q.limit));

    const rows: Record<string, unknown>[] = await this.db.query(
      `SELECT * FROM support_cases ${where}
       ORDER BY id DESC LIMIT $${args.length}`,
      args,
    );
    return rows.map(caseView);
  }

  /** The cases this user reported, newest first: how they follow a complaint they opened. */
  async listMine(userId: number, page: number, limit: number) {
    const [{ count }]: { count: number }[] = await this.db.query(
      'SELECT count(*)::int AS count FROM support_cases WHERE reporter_id=$1',
      [userId],
    );
    const rows: Record<string, unknown>[] = await this.db.query(
      `SELECT c.*,
              (SELECT count(*)::int FROM case_evidence e WHERE e.case_id = c.id) AS evidence_count
         FROM support_cases c
        WHERE c.reporter_id=$1
        ORDER BY c.id DESC LIMIT $2 OFFSET $3`,
      [userId, limit, (page - 1) * limit],
    );
    return { data: rows.map(caseView), meta: { page, limit, total: count } };
  }

  async one(u: Principal, id: number) {
    const [row] = await this.db.query(
      'SELECT * FROM support_cases WHERE id=$1',
      [id],
    );

    if (!row) {
      throw new NotFoundException('Case not found');
    }

    ownOrOfficer(u, row.reporter_id);

    return caseView(row);
  }

  /** What happened in the app around a case (officers only; the controller checks). */
  async logs(id: number, q: Record<string, unknown>) {
    const [row] = await this.db.query(
      'SELECT id, reporter_id, subject_id, ride_id, created_at FROM support_cases WHERE id=$1',
      [id],
    );

    if (!row) {
      throw new NotFoundException('Case not found');
    }

    return this.requestLogs.forCase(
      {
        caseId: row.id,
        reporterId: row.reporter_id,
        subjectId: row.subject_id,
        rideId: row.ride_id,
        reportedAt: row.created_at,
      },
      q,
    );
  }

  async update(
    u: Principal,
    ctx: AuditContext,
    id: number,
    rawBody: unknown,
  ) {
    officer(u);

    const body = jsonBody(rawBody, ['assignedTo', 'status', 'resolution']);

    if (!Object.keys(body).length) {
      throw new BadRequestException(
        'Send at least one of assignedTo, status and resolution',
      );
    }

    return this.db.transaction(async (m) => {
      const old = await lockCase(m, id);

      if (['UPHELD', 'DISMISSED', 'WITHDRAWN'].includes(old.status)) {
        throw new ConflictException('Case already closed');
      }

      const status =
        body.status === undefined
          ? old.status
          : oneOf(body.status, statuses, 'status');

      const transitions: Record<string, string[]> = {
        OPEN: [
          'OPEN',
          'UNDER_REVIEW',
          'UPHELD',
          'DISMISSED',
          'WITHDRAWN',
        ],
        UNDER_REVIEW: [
          'UNDER_REVIEW',
          'UPHELD',
          'DISMISSED',
          'WITHDRAWN',
        ],
      };

      if (!transitions[old.status]?.includes(status)) {
        throw new ConflictException(
          'Invalid case status transition',
        );
      }

      const assigned =
        body.assignedTo === undefined
          ? old.assigned_to
          : await assigneeOf(m, body.assignedTo, old.assigned_to);

      const resolution =
        body.resolution === undefined
          ? old.resolution
          : nonempty(body.resolution, 'resolution');

      const final = ['UPHELD', 'DISMISSED'].includes(status);

      if (final && (!assigned || !resolution)) {
        throw new BadRequestException(
          'Resolved case needs assignedTo and resolution',
        );
      }

      // TypeORM PostgreSQL UPDATE RETURNING result: [rows, affectedCount]
      const result = await m.query(
        `UPDATE support_cases
         SET assigned_to=$2,
             status=$3,
             resolution=$4,
             resolved_at=$5
         WHERE id=$1
         RETURNING *`,
        [
          id,
          assigned,
          status,
          resolution,
          final ? new Date() : null,
        ],
      );

      const row = result[0][0];

      await this.audit.record(
        m,
        ctx,
        'CASE_UPDATED',
        'support_cases',
        id,
        old,
        row,
      );

      return caseView(row);
    });
  }

  async withdraw(
    u: Principal,
    ctx: AuditContext,
    id: number,
  ) {
    return this.db.transaction(async (m) => {
      const old = await lockCase(m, id);

      ownOrOfficer(u, old.reporter_id);

      if (!['OPEN', 'UNDER_REVIEW'].includes(old.status)) {
        throw new ConflictException(
          'Case cannot be withdrawn',
        );
      }

      // Correctly extract the updated row from TypeORM's result
      const result = await m.query(
        `UPDATE support_cases
         SET status='WITHDRAWN'
         WHERE id=$1
         RETURNING *`,
        [id],
      );

      const row = result[0][0];

      await this.audit.record(
        m,
        ctx,
        'CASE_WITHDRAWN',
        'support_cases',
        id,
        old,
        row,
      );

      return caseView(row);
    });
  }
}
