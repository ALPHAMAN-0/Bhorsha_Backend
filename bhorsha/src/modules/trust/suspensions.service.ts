import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { NotifyService } from '../notify/notify.service.js';
import { LocationService } from '../realtime/location.service.js';

/** README §16: this many counted strikes suspend a user. */
export const STRIKES_TO_SUSPEND = 3;

/** The strikes that count: ACTIVE, not expired, with no PENDING appeal. */
const COUNTED_STRIKES_SQL = `
SELECT s.id,
       EXISTS (SELECT 1
                 FROM suspension_strikes ss
                 JOIN suspensions x ON x.id = ss.suspension_id
                WHERE ss.strike_id = s.id AND x.lifted_at IS NULL) AS used
  FROM strikes s
 WHERE s.user_id = $1
   AND s.status = 'ACTIVE'
   AND s.expires_at > now()
   AND NOT EXISTS (SELECT 1 FROM appeals a WHERE a.strike_id = s.id AND a.status = 'PENDING')
 ORDER BY s.id`;

export interface UserLock {
  id: number;
  email: string | null;
  full_name: string;
  suspended_until: Date | null;
}

export interface SuspensionRow {
  id: number;
  user_id: number;
  strike_count: number;
  starts_at: Date;
  ends_at: Date;
  previous_until: Date | null;
  /** Set by suspendIfDue: a driver profile was set OFFLINE, so notifySuspended clears the GEO sets. */
  driver_went_offline?: boolean;
}

type LiftReason = 'STRIKE_REVOKED' | 'APPEAL_ACCEPTED';

@Injectable()
export class SuspensionsService {
  private readonly logger = new Logger(SuspensionsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly notify: NotifyService,
    private readonly location: LocationService,
  ) {}

  /**
   * Locks the user row, so two strikes (or a strike and an appeal) at once are counted one by one.
   * FOR NO KEY UPDATE excludes the other strike flows the same way, but does not block inserts
   * of rows that reference the user (rides, payments, ...).
   */
  async lockUser(m: EntityManager, userId: number): Promise<UserLock> {
    const [user] = await m.query(
      'SELECT id, email, full_name, suspended_until FROM users WHERE id=$1 FOR NO KEY UPDATE',
      [userId],
    );
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return user;
  }

  /**
   * After a strike is issued (the user must be locked by this transaction): at 3 counted strikes
   * that no live suspension uses yet, suspends the user for 7 days. Returns the suspension, or null.
   * A strike starts at most one suspension, so a 4th strike during a suspension starts none.
   */
  async suspendIfDue(m: EntityManager, user: UserLock): Promise<SuspensionRow | null> {
    const counted: { id: number; used: boolean }[] = await m.query(COUNTED_STRIKES_SQL, [user.id]);
    const fresh = counted.filter((strike) => !strike.used);
    if (counted.length < STRIKES_TO_SUSPEND || fresh.length < STRIKES_TO_SUSPEND) {
      return null;
    }

    const [suspension]: SuspensionRow[] = await m.query(
      `INSERT INTO suspensions (user_id, strike_count, starts_at, ends_at, previous_until)
       VALUES ($1, $2, now(), now() + interval '7 days',
               CASE WHEN $3::timestamptz > now() THEN $3::timestamptz END)
       RETURNING *`,
      [user.id, fresh.length, user.suspended_until],
    );
    await m.query(
      `INSERT INTO suspension_strikes (suspension_id, strike_id)
       SELECT $1, unnest($2::int[])`,
      [suspension.id, fresh.map((strike) => strike.id)],
    );
    await m.query(
      'UPDATE users SET suspended_until=GREATEST(suspended_until, $2::timestamptz) WHERE id=$1',
      [user.id, suspension.ends_at],
    );
    // A suspended driver must not stay available: OFFLINE now, out of the GEO sets after the commit.
    const [off] = await m.query(
      `WITH o AS (
         UPDATE driver_profiles SET status='OFFLINE'
          WHERE user_id=$1 AND status <> 'OFFLINE'
          RETURNING 1)
       SELECT count(*)::int AS n FROM o`,
      [user.id],
    );
    suspension.driver_went_offline = Number(off?.n ?? 0) > 0;
    return suspension;
  }

  /**
   * After a strike stops counting (revoked, or overturned by an accepted appeal): locks the user,
   * recounts and, under 3, lifts the live suspensions this strike belongs to. suspended_until goes
   * back to the latest end among the suspensions left, or to the value before them; never later,
   * so a user whom an admin has freed meanwhile stays free.
   */
  async reconsider(
    m: EntityManager,
    userId: number,
    strikeId: number,
    reason: LiftReason,
  ): Promise<number[]> {
    const user = await this.lockUser(m, userId);
    const counted: unknown[] = await m.query(COUNTED_STRIKES_SQL, [userId]);
    if (counted.length >= STRIKES_TO_SUSPEND) {
      return [];
    }

    const live: SuspensionRow[] = await m.query(
      `SELECT x.*
         FROM suspensions x
         JOIN suspension_strikes ss ON ss.suspension_id = x.id
        WHERE ss.strike_id = $1 AND x.lifted_at IS NULL
        ORDER BY x.id
          FOR UPDATE OF x`,
      [strikeId],
    );
    if (live.length === 0) {
      return [];
    }
    const ids = live.map((s) => s.id);
    await m.query(
      `UPDATE suspensions SET lifted_at=now(), lifted_reason=$2 WHERE id = ANY($1::bigint[])`,
      [ids, reason],
    );

    const [left] = await m.query(
      'SELECT max(ends_at) AS ends_at FROM suspensions WHERE user_id=$1 AND lifted_at IS NULL',
      [userId],
    );
    const ms = (d: Date | null) => (d ? new Date(d).getTime() : -Infinity);
    const before = live[0].previous_until;
    const restored: Date | null = left?.ends_at ?? before ?? null;

    // A later value than these suspensions can explain was set by someone else (an admin): keep it.
    const explained = Math.max(...live.map((s) => ms(s.ends_at)), ms(live[0].previous_until), ms(left?.ends_at ?? null));
    if (user.suspended_until && ms(user.suspended_until) > explained) {
      return ids;
    }
    const next = restored && ms(restored) > ms(user.suspended_until) ? user.suspended_until : restored;
    await m.query('UPDATE users SET suspended_until=$2 WHERE id=$1', [userId, next]);
    return ids;
  }

  /**
   * After the commit: takes a driver out of the live GEO sets and emails the user about the
   * suspension. It never throws.
   */
  async notifySuspended(user: UserLock, suspension: SuspensionRow): Promise<void> {
    if (suspension.driver_went_offline) {
      try {
        await this.location.driverOffline(user.id);
      } catch (error) {
        this.logger.error(`Could not remove driver #${user.id} from the live sets: ${(error as Error).message}`);
      }
    }
    try {
      if (!user.email) {
        return;
      }
      const until = new Date(suspension.ends_at).toUTCString();
      const sent = await this.notify.sendEmail({
        to: user.email,
        fromName: 'Bhorsha Support',
        subject: 'Your Bhorsha account is suspended for 7 days',
        html:
          `<p>Hello ${escapeHtml(user.full_name)},</p>` +
          `<p>You have ${suspension.strike_count} active strikes, so your account is suspended until ${until}.` +
          ` You can still sign in, see your data, cancel, finish a trip in progress and appeal a strike.</p>` +
          `<p>A strike under appeal does not count, and a suspension ends at once if an appeal is accepted.</p>`,
      });
      if (!sent) {
        this.logger.warn(`The suspension email to user #${user.id} was not delivered`);
      }
    } catch (error) {
      this.logger.error(`Could not email user #${user.id} about a suspension: ${(error as Error).message}`);
    }
  }

  /**
   * A user's suspensions, newest first, with the strikes behind each. An admin can free the account
   * early (PATCH /users/:id): then none is active, although no strike was taken back.
   */
  async listFor(userId: number, page: number, limit: number) {
    const [{ count }] = await this.db.query('SELECT count(*)::int AS count FROM suspensions WHERE user_id=$1', [
      userId,
    ]);
    const data = await this.db.query(
      `SELECT x.id, x.user_id AS "userId", x.reason, x.strike_count AS "strikeCount",
              x.starts_at AS "startsAt", x.ends_at AS "endsAt", x.previous_until AS "previousUntil",
              x.lifted_at AS "liftedAt", x.lifted_reason AS "liftedReason",
              (x.lifted_at IS NULL AND x.ends_at > now() AND COALESCE(u.suspended_until > now(), false)) AS active,
              COALESCE((SELECT array_agg(ss.strike_id ORDER BY ss.strike_id)
                          FROM suspension_strikes ss WHERE ss.suspension_id = x.id), '{}') AS "strikeIds"
         FROM suspensions x
         JOIN users u ON u.id = x.user_id
        WHERE x.user_id = $1
        ORDER BY x.id DESC
        LIMIT $2 OFFSET $3`,
      [userId, limit, (page - 1) * limit],
    );
    return { data, meta: { page, limit, total: count as number } };
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
