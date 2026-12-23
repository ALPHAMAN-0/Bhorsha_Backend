
import {
  ConflictException,
  ForbiddenException,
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
} from '../../common/guards/support-auth.js';
import { jsonBody, limitOf, nonempty, oneOf } from '../../common/input.js';
import { AppealStatus } from './entities/appeal.entity.js';
import { lockStrike } from './locks.js';
import { SuspensionsService, type SuspensionRow, type UserLock } from './suspensions.service.js';

@Injectable()
export class AppealsService {
  constructor(
    private readonly db: DataSource,
    private readonly audit: AuditLogsService,
    private readonly suspensions: SuspensionsService,
  ) {}

  async submit(
    u: Principal,
    ctx: AuditContext,
    strikeId: number,
    rawBody: unknown,
  ) {
    const body = jsonBody(rawBody, ['statement']);
    const statement = nonempty(body.statement, 'statement');

    return this.db.transaction(async (m) => {
      const strike = await lockStrike(m, strikeId);

      if (strike.user_id !== u.id) {
        throw new ForbiddenException(
          'Only the struck user can appeal',
        );
      }

      if (strike.status !== 'ACTIVE') {
        throw new ConflictException('Strike is not active');
      }

      const [row] = await m.query(
        `INSERT INTO appeals (strike_id, statement)
         VALUES ($1, $2)
         RETURNING *`,
        [strikeId, statement],
      );

      await this.audit.record(
        m,
        ctx,
        'APPEAL_SUBMITTED',
        'appeals',
        row.id,
        null,
        row,
      );

      return row;
    });
  }

  /** The appeals, newest first, each with the strike it is about (officers only; the controller checks). */
  async list(q: Record<string, unknown>) {
    const args: unknown[] = [];
    let where = '';

    if (q.status !== undefined) {
      args.push(oneOf(q.status, Object.values(AppealStatus), 'status'));
      where = 'WHERE a.status=$1';
    }

    args.push(limitOf(q.limit));

    return this.db.query(
      `SELECT a.*,
              jsonb_build_object(
                'id', s.id, 'user_id', s.user_id, 'case_id', s.case_id, 'issued_by', s.issued_by,
                'reason', s.reason, 'status', s.status,
                'issued_at', s.issued_at, 'expires_at', s.expires_at) AS strike
         FROM appeals a
         JOIN strikes s ON s.id = a.strike_id
        ${where}
        ORDER BY a.id DESC LIMIT $${args.length}`,
      args,
    );
  }

  async decide(
    u: Principal,
    ctx: AuditContext,
    id: number,
    rawBody: unknown,
  ) {
    officer(u);

    const body = jsonBody(rawBody, ['status', 'decisionReason']);
    const status = oneOf(
      body.status,
      ['ACCEPTED', 'REJECTED'] as const,
      'status',
    );

    const reason = nonempty(
      body.decisionReason,
      'decisionReason',
    );

    const decided = await this.db.transaction(async (m) => {
      const [old] = await m.query(
        `SELECT a.*, s.user_id, s.issued_by,
                s.status AS strike_status
         FROM appeals a
         JOIN strikes s ON s.id = a.strike_id
         WHERE a.id = $1
         FOR UPDATE OF a, s`,
        [id],
      );

      if (!old) {
        throw new NotFoundException('Appeal not found');
      }

      if (old.status !== 'PENDING') {
        throw new ConflictException('Appeal already decided');
      }

      if (old.issued_by === u.id || old.user_id === u.id) {
        throw new ForbiddenException(
          'Issuer or struck user cannot decide this appeal',
        );
      }

      // Fixed: extract updated appeal row correctly
      const result = await m.query(
        `UPDATE appeals
         SET status=$2,
             decided_by=$3,
             decision_reason=$4,
             decided_at=now()
         WHERE id=$1
         RETURNING *`,
        [id, status, u.id, reason],
      );

      const row = result[0][0];

      if (status === 'ACCEPTED') {
        if (old.strike_status !== 'ACTIVE') {
          throw new ConflictException(
            'Strike no longer active',
          );
        }

        const before = await lockStrike(m, old.strike_id);

        // Fixed: extract updated strike row correctly
        const strikeResult = await m.query(
          `UPDATE strikes
           SET status='OVERTURNED'
           WHERE id=$1
           RETURNING *`,
          [old.strike_id],
        );

        const after = strikeResult[0][0];

        await this.audit.record(
          m,
          ctx,
          'STRIKE_OVERTURNED',
          'strikes',
          old.strike_id,
          before,
          after,
        );

        // An accepted appeal can bring the user under 3 strikes: lift the suspension it caused.
        await this.suspensions.reconsider(m, old.user_id, old.strike_id, 'APPEAL_ACCEPTED');
      }

      // A rejected appeal puts the strike back in the count: the user may be at 3 again.
      let locked: UserLock | null = null;
      let suspension: SuspensionRow | null = null;
      if (status === 'REJECTED') {
        locked = await this.suspensions.lockUser(m, old.user_id);
        suspension = await this.suspensions.suspendIfDue(m, locked);
      }

      const {
        user_id,
        issued_by,
        strike_status,
        ...appealBefore
      } = old;

      await this.audit.record(
        m,
        ctx,
        'APPEAL_DECIDED',
        'appeals',
        id,
        appealBefore,
        row,
      );

      return { row, locked, suspension };
    });

    // After the commit: a failed email must not undo the decision or the suspension.
    if (decided.locked && decided.suspension) {
      await this.suspensions.notifySuspended(decided.locked, decided.suspension);
    }
    return decided.row;
  }
}
