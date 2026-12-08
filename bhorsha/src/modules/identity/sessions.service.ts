import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import { inTransaction, type Tx } from '../../common/transaction.js';
import { Role } from './entities/user.entity.js';

/** Why a session ended: the column auth_sessions.revoked_reason. */
export type EndReason = 'LOGOUT' | 'OTHER_DEVICE' | 'TOKEN_REUSED' | 'PASSWORD_RESET' | 'DEACTIVATED';

/** What the access token carries. The guard re-reads the user and the session anyway. */
export interface JwtPayload {
  sub: number;
  role: Role;
  /** The session (device) the token belongs to. */
  sid: string;
}

export interface DeviceInfo {
  deviceId?: string | null;
  deviceName?: string | null;
  userAgent?: string | null;
  ip?: string | null;
}

export interface SessionTokens {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: string;
  refreshToken: string;
  refreshExpiresInDays: number;
  sessionId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A spent refresh token sent again this soon after it was used, while the token it was swapped
 * for is still unused, is the app retrying a refresh whose answer it never got (a dropped mobile
 * connection): it gets a new pair instead of being logged out. Any other reuse ends the session.
 */
const RETRY_GRACE = '30 seconds';
const HOUR_MS = 60 * 60_000;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** What a device that was logged out is told on its next request. */
export function endedMessage(reason: string | null): string {
  switch (reason) {
    case 'OTHER_DEVICE':
      return 'Logged out: your account was logged in on another device';
    case 'PASSWORD_RESET':
      return 'Logged out: the password was changed';
    case 'TOKEN_REUSED':
      return 'Logged out: this login was used from two places; log in again';
    case 'DEACTIVATED':
      return 'Account deactivated';
    default:
      return 'Logged out: log in again';
  }
}

/**
 * Logins as sessions, one per device (README §18). The access token (15 minutes) names its
 * session; the refresh token (JWT_REFRESH_TTL_DAYS, default 30) is stored as a hash and works once:
 * each refresh returns a new pair, and a refresh token used twice ends its session, so a stolen
 * copy stops working for both holders. A driver has one device (FR-ID-3): logging in ends the
 * others at their next request. Every hour, ended and abandoned sessions are removed.
 */
@Injectable()
export class SessionsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Sessions');
  private readonly expiresIn: string;
  private readonly refreshDays: number;
  private readonly endListeners: ((sessionId: string) => void)[] = [];
  private readonly job = new IntervalJob('SessionsPrune', HOUR_MS, () => this.prune());

  constructor(
    private readonly dataSource: DataSource,
    private readonly jwt: JwtService,
    config: ConfigService,
  ) {
    this.expiresIn = config.get<string>('JWT_ACCESS_TTL') || '15m';
    this.refreshDays = Number(config.get<string>('JWT_REFRESH_TTL_DAYS') || 30);
  }

  onApplicationBootstrap(): void {
    this.job.start(15 * 60_000);
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  /**
   * A new session after a right password. The user row is locked and read again first: a password
   * reset (which ends every session) either waits for this login, or this login sees the new
   * password hash and is refused; a driver's two logins at once take turns.
   */
  async start(user: { id: number; passwordHash: string }, device: DeviceInfo): Promise<SessionTokens> {
    const sessionId = randomUUID();
    const refreshToken = newRefreshToken();
    const role = await inTransaction(this.dataSource, async (tx) => {
      const current = await tx.one<{ passwordHash: string; isActive: boolean; role: Role }>(
        'SELECT password_hash AS "passwordHash", is_active AS "isActive", role FROM users WHERE id = $1 FOR NO KEY UPDATE',
        [user.id],
      );
      if (!current || current.passwordHash !== user.passwordHash) {
        throw new UnauthorizedException('Invalid phone or password');
      }
      if (!current.isActive) {
        throw new ForbiddenException('Account is deactivated');
      }
      if (current.role === Role.DRIVER) {
        // One device per driver.
        await this.endAll(tx, user.id, 'OTHER_DEVICE');
      }
      await tx.rows(
        `INSERT INTO auth_sessions (id, user_id, device_id, device_name, user_agent, ip)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          sessionId,
          user.id,
          device.deviceId ?? null,
          device.deviceName ?? null,
          device.userAgent?.slice(0, 300) ?? null,
          device.ip ?? null,
        ],
      );
      await this.saveRefreshToken(tx, sessionId, refreshToken);
      return current.role;
    });
    return this.tokens({ id: user.id, role }, sessionId, refreshToken);
  }

  /**
   * A refresh token for a new pair. The old one is spent; a spent one sent again ends the session,
   * unless it is a retry of a refresh whose answer never arrived (RETRY_GRACE).
   */
  async refresh(refreshToken: string, ip: string | null): Promise<SessionTokens & { userId: number }> {
    const outcome = await inTransaction(this.dataSource, async (tx) => {
      // The session row lock makes the refreshes of one session take turns.
      const row = await tx.one<{
        id: number;
        used: boolean;
        justUsed: boolean;
        expired: boolean;
        sessionId: string;
        revokedReason: string | null;
        userId: number;
        role: Role;
        isActive: boolean;
      }>(
        `SELECT t.id, t.used_at IS NOT NULL AS used, coalesce(t.used_at > now() - interval '${RETRY_GRACE}', false) AS "justUsed",
                t.expires_at <= now() AS expired,
                s.id AS "sessionId", s.revoked_reason AS "revokedReason",
                u.id AS "userId", u.role, u.is_active AS "isActive"
           FROM refresh_tokens t
           JOIN auth_sessions s ON s.id = t.session_id
           JOIN users u ON u.id = s.user_id
          WHERE t.token_hash = $1
            FOR NO KEY UPDATE OF t, s`,
        [sha256(refreshToken)],
      );
      if (!row) {
        return { error: 'Invalid refresh token: log in again' };
      }
      if (row.revokedReason !== null) {
        return { error: endedMessage(row.revokedReason) };
      }
      // A retry only if no token issued after this one was used. Asked in its own statement, after
      // the lock: a refresh that committed while this one waited is seen.
      const retry =
        row.used &&
        row.justUsed &&
        !(await tx.one<{ laterUsed: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM refresh_tokens
                           WHERE session_id = $1 AND id > $2 AND used_at IS NOT NULL) AS "laterUsed"`,
          [row.sessionId, row.id],
        ))!.laterUsed;
      if (row.used && !retry) {
        // Someone else has a copy: end the session for whoever holds it.
        await this.end(tx, row.sessionId, 'TOKEN_REUSED');
        return { error: endedMessage('TOKEN_REUSED') };
      }
      if (!row.used && row.expired) {
        return { error: 'The login has expired: log in again' };
      }
      if (!row.isActive) {
        await this.end(tx, row.sessionId, 'DEACTIVATED');
        return { error: endedMessage('DEACTIVATED') };
      }
      const next = newRefreshToken();
      if (retry) {
        // The answer that never arrived carried a token: it is replaced by this one.
        await tx.rows('UPDATE refresh_tokens SET used_at = now() WHERE session_id = $1 AND used_at IS NULL', [
          row.sessionId,
        ]);
      } else {
        await tx.rows('UPDATE refresh_tokens SET used_at = now() WHERE id = $1', [row.id]);
      }
      await this.saveRefreshToken(tx, row.sessionId, next);
      await tx.rows('UPDATE auth_sessions SET last_used_at = now(), ip = coalesce($2, ip) WHERE id = $1', [
        row.sessionId,
        ip,
      ]);
      return { row, next };
    });
    // Outside the transaction, so ending a session for a reused token is kept.
    if ('error' in outcome) {
      throw new UnauthorizedException(outcome.error);
    }
    const tokens = await this.tokens({ id: outcome.row.userId, role: outcome.row.role }, outcome.row.sessionId, outcome.next);
    return { ...tokens, userId: outcome.row.userId };
  }

  /**
   * The user behind an access token, read fresh with their session: a role change, a
   * deactivation or an ended session applies at the next request.
   */
  async authenticate(payload: Partial<JwtPayload>): Promise<AuthUser> {
    const userId = Number(payload.sub);
    if (!Number.isSafeInteger(userId) || typeof payload.sid !== 'string' || !UUID.test(payload.sid)) {
      throw new UnauthorizedException('Missing or invalid access token');
    }
    const [row]: {
      id: number;
      role: Role;
      isActive: boolean;
      suspendedUntil: Date | null;
      sessionUser: number | null;
      revokedReason: string | null;
    }[] = await this.dataSource.query(
      `SELECT u.id, u.role, u.is_active AS "isActive", u.suspended_until AS "suspendedUntil",
              s.user_id AS "sessionUser", s.revoked_reason AS "revokedReason"
         FROM users u
         LEFT JOIN auth_sessions s ON s.id = $2
        WHERE u.id = $1`,
      [userId, payload.sid],
    );
    if (!row || !row.isActive) {
      throw new UnauthorizedException('Account not found or deactivated');
    }
    if (row.sessionUser !== row.id || row.revokedReason !== null) {
      throw new UnauthorizedException(endedMessage(row.revokedReason));
    }
    return { id: row.id, role: row.role, suspendedUntil: row.suspendedUntil, sessionId: payload.sid };
  }

  /** Logs this device out. */
  async logout(user: AuthUser): Promise<{ message: string }> {
    if (!user.sessionId) {
      throw new BadRequestException('This request has no login session to end (log in with a token)');
    }
    await inTransaction(this.dataSource, (tx) => this.end(tx, user.sessionId!, 'LOGOUT'));
    this.notifyEnded(user.sessionId);
    return { message: 'Logged out' };
  }

  /**
   * Called with the session id after a logout is committed, so the socket layer can close that
   * session's sockets at once. Other ways a session ends (another device, deactivation, a reused
   * token) are caught by the socket layer's periodic check through liveSessionIds.
   */
  onSessionEnded(listener: (sessionId: string) => void): void {
    this.endListeners.push(listener);
  }

  /** Which of these sessions can still be used: not ended, and their user is active. One query. */
  async liveSessionIds(sessionIds: string[]): Promise<Set<string>> {
    const ids = sessionIds.filter((id) => UUID.test(id));
    if (ids.length === 0) {
      return new Set();
    }
    const rows: { id: string }[] = await this.dataSource.query(
      `SELECT s.id FROM auth_sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id = ANY($1::uuid[]) AND s.revoked_at IS NULL AND u.is_active`,
      [ids],
    );
    return new Set(rows.map((row) => row.id));
  }

  private notifyEnded(sessionId: string): void {
    for (const listener of this.endListeners) {
      try {
        listener(sessionId);
      } catch (error) {
        this.logger.warn(`Session-ended listener failed: ${(error as Error).message}`);
      }
    }
  }

  /**
   * Removes what can no longer be used: sessions ended 30 days ago, sessions nobody refreshed
   * since their refresh token expired, and refresh tokens spent a week ago (a replay of one that
   * old is simply refused).
   */
  async prune(): Promise<void> {
    await this.dataSource.query(`DELETE FROM auth_sessions WHERE revoked_at < now() - interval '30 days'`);
    await this.dataSource.query(
      'DELETE FROM auth_sessions WHERE revoked_at IS NULL AND last_used_at < now() - make_interval(days => $1)',
      [this.refreshDays + 1],
    );
    await this.dataSource.query(`DELETE FROM refresh_tokens WHERE used_at < now() - interval '7 days'`);
    this.logger.debug('Pruned ended and abandoned sessions');
  }

  async end(tx: Tx, sessionId: string, reason: EndReason): Promise<void> {
    await tx.rows(
      `UPDATE auth_sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL`,
      [sessionId, reason],
    );
  }

  async endAll(tx: Tx, userId: number, reason: EndReason): Promise<void> {
    await tx.rows(
      `UPDATE auth_sessions SET revoked_at = now(), revoked_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId, reason],
    );
  }

  private async saveRefreshToken(tx: Tx, sessionId: string, token: string): Promise<void> {
    await tx.rows(
      `INSERT INTO refresh_tokens (session_id, token_hash, expires_at)
       VALUES ($1, $2, now() + make_interval(days => $3))`,
      [sessionId, sha256(token), this.refreshDays],
    );
  }

  private async tokens(user: { id: number; role: Role }, sessionId: string, refreshToken: string): Promise<SessionTokens> {
    const payload: JwtPayload = { sub: user.id, role: user.role, sid: sessionId };
    return {
      accessToken: await this.jwt.signAsync(payload),
      tokenType: 'Bearer',
      expiresIn: this.expiresIn,
      refreshToken,
      refreshExpiresInDays: this.refreshDays,
      sessionId,
    };
  }
}

/** 256 random bits, URL-safe. */
function newRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}
