
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AuditLogsService,
  type AuditContext,
} from '../audit/audit-logs.service.js';
import {
  type Principal,
  officer,
  ownOrOfficer,
} from '../../common/guards/support-auth.js';
import {
  positiveId,
  nonempty,
  oneOf,
  limitOf,
  futureDate,
  jsonBody,
} from '../../common/input.js';
import { StrikeStatus } from './entities/strike.entity.js';
import { lockCase, lockStrike } from './locks.js';
import { SuspensionsService } from './suspensions.service.js';

/** ADR-018: a strike expires 90 days after it is issued, and never lasts longer. */
const STRIKE_LIFETIME_MS = 90 * 24 * 60 * 60_000;

@Injectable()
export class StrikesService {
  constructor(
    private readonly db: DataSource,
    private readonly audit: AuditLogsService,
    private readonly suspensions: SuspensionsService,
  ) {}

  async create(
    u: Principal,
    ctx: AuditContext,
    rawBody: unknown,
  ) {
    officer(u);

    const body = jsonBody(rawBody, ['caseId', 'userId', 'reason']);
    const caseId = positiveId(body.caseId, 'caseId');
    const userId = positiveId(body.userId, 'userId');
    const reason = nonempty(body.reason, 'reason');

    if (userId === u.id) {
      throw new BadRequestException(
        'Cannot issue strike to yourself',
      );
    }

    const made = await this.db.transaction(async (m) => {
      const c = await lockCase(m, caseId);

      if (c.status !== 'UPHELD') {
        throw new ConflictException(
          'Strike requires an upheld case',
        );
      }

      if (c.subject_id !== userId) {
        throw new ConflictException(
          'Strike must name the case subject',
        );
      }

      // Lock the user first, so two strikes at once cannot both miss the threshold.
      const locked = await this.suspensions.lockUser(m, userId);

      const [row] = await m.query(
        `INSERT INTO strikes
         (user_id, case_id, issued_by, reason, issued_at, expires_at)
         VALUES ($1, $2, $3, $4, now(), now() + interval '90 days')
         RETURNING *`,
        [userId, caseId, u.id, reason],
      );

      await this.audit.record(
        m,
        ctx,
        'STRIKE_ISSUED',
        'strikes',
        row.id,
        null,
        row,
      );

      const suspension = await this.suspensions.suspendIfDue(m, locked);

      return { row, locked, suspension };
    });

    // After the commit: a failed email must not undo the strike or the suspension.
    if (made.suspension) {
      await this.suspensions.notifySuspended(made.locked, made.suspension);
    }
    return made.row;
  }

  async list(q: Record<string, unknown>) {
    const args: unknown[] = [];
    const where: string[] = [];

    if (q.userId !== undefined) {
      args.push(positiveId(q.userId, 'userId'));
      where.push(`user_id=$${args.length}`);
    }

    if (q.status !== undefined) {
      args.push(
        oneOf(q.status, Object.values(StrikeStatus), 'status'),
      );
      where.push(`status=$${args.length}`);
    }

    args.push(limitOf(q.limit));

    return this.db.query(
      `SELECT * FROM strikes
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY id DESC LIMIT $${args.length}`,
      args,
    );
  }

  /** This user's strikes, newest first, each with its appeal (null while there is none). */
  async listMine(userId: number, page: number, limit: number) {
    const [{ count }]: { count: number }[] = await this.db.query(
      'SELECT count(*)::int AS count FROM strikes WHERE user_id=$1',
      [userId],
    );
    const data: Record<string, unknown>[] = await this.db.query(
      `SELECT s.*,
              CASE WHEN a.id IS NULL THEN NULL ELSE jsonb_build_object(
                'id', a.id, 'status', a.status, 'statement', a.statement,
                'decision_reason', a.decision_reason,
                'created_at', a.created_at, 'decided_at', a.decided_at) END AS appeal
         FROM strikes s
         LEFT JOIN appeals a ON a.strike_id = s.id
        WHERE s.user_id=$1
        ORDER BY s.id DESC LIMIT $2 OFFSET $3`,
      [userId, limit, (page - 1) * limit],
    );
    return { data, meta: { page, limit, total: count } };
  }

  async one(u: Principal, id: number) {
    const [row] = await this.db.query(
      'SELECT * FROM strikes WHERE id=$1',
      [id],
    );

    if (!row) {
      throw new NotFoundException('Strike not found');
    }

    ownOrOfficer(u, row.user_id);

    return row;
  }

  async update(
    u: Principal,
    ctx: AuditContext,
    id: number,
    rawBody: unknown,
  ) {
    officer(u);

    const body = jsonBody(rawBody, ['reason', 'expiresAt']);

    if (!Object.keys(body).length) {
      throw new BadRequestException(
        'Send at least one of reason and expiresAt',
      );
    }

    return this.db.transaction(async (m) => {
      const old = await lockStrike(m, id);

      if (old.status !== 'ACTIVE') {
        throw new ConflictException(
          'Only active strikes can be edited',
        );
      }

      // An expired strike no longer counts; a new expiry would bring it back.
      if (new Date(old.expires_at).getTime() <= Date.now()) {
        throw new ConflictException(
          'This strike has expired and can no longer be edited',
        );
      }

      const reason =
        body.reason === undefined
          ? old.reason
          : nonempty(body.reason, 'reason');

      const expires =
        body.expiresAt === undefined
          ? old.expires_at
          : futureDate(body.expiresAt);

      if (
        new Date(expires).getTime() <=
        new Date(old.issued_at).getTime()
      ) {
        throw new BadRequestException(
          'Expiry must be after issue',
        );
      }

      // Only a new expiry: the stored one came from now() + interval '90 days' in SQL.
      if (
        body.expiresAt !== undefined &&
        new Date(expires).getTime() >
          new Date(old.issued_at).getTime() + STRIKE_LIFETIME_MS
      ) {
        throw new BadRequestException(
          'A strike lasts at most 90 days from its issue: expiresAt can be at most that',
        );
      }

      // Fixed: extract the actual updated row
      const result = await m.query(
        `UPDATE strikes
         SET reason=$2, expires_at=$3
         WHERE id=$1
         RETURNING *`,
        [id, reason, expires],
      );

      const row = result[0][0];

      await this.audit.record(
        m,
        ctx,
        'STRIKE_UPDATED',
        'strikes',
        id,
        old,
        row,
      );

      return row;
    });
  }

  async revoke(
    u: Principal,
    ctx: AuditContext,
    id: number,
  ) {
    officer(u);

    return this.db.transaction(async (m) => {
      const old = await lockStrike(m, id);

      if (old.status !== 'ACTIVE') {
        throw new ConflictException(
          'Only active strikes can be revoked',
        );
      }

      // Fixed: extract the actual revoked row
      const result = await m.query(
        `UPDATE strikes
         SET status='REVOKED', revoked_at=now()
         WHERE id=$1
         RETURNING *`,
        [id],
      );

      const row = result[0][0];

      await this.audit.record(
        m,
        ctx,
        'STRIKE_REVOKED',
        'strikes',
        id,
        old,
        row,
      );

      await this.suspensions.reconsider(m, old.user_id, id, 'STRIKE_REVOKED');

      return row;
    });
  }
}
