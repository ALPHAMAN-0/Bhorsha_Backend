import { BadRequestException, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { type JwtPayload, SessionsService } from '../identity/sessions.service.js';
import type { Role } from '../identity/entities/user.entity.js';
import { TICKET_STORE, TICKET_TTL_SECONDS, type TicketStore } from './ticket-store.js';

export interface Handshake {
  auth?: Record<string, unknown>;
  headers?: Record<string, string | string[] | undefined>;
}

/**
 * The socket handshake check: the same rules as the HTTP guard (SessionsService.authenticate reads
 * the user and the session fresh, so a revoked session or a deactivated user is refused), by an
 * access token or by a one-time ticket from POST /realtime/ticket.
 */
@Injectable()
export class SocketAuthService {
  constructor(
    @Inject(JwtService) private readonly jwt: JwtService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(TICKET_STORE) private readonly tickets: TicketStore,
  ) {}

  async authenticate(handshake: Handshake, allowed: Role[]): Promise<AuthUser> {
    const user = await this.identify(handshake);
    if (!allowed.includes(user.role)) {
      throw new ForbiddenException('Your role cannot use this socket namespace');
    }
    return user;
  }

  /** A one-time ticket for this login session: a web app behind a proxy has no token to send itself. */
  async issueTicket(user: AuthUser): Promise<{ ticket: string; expiresInSeconds: number }> {
    if (!user.sessionId) {
      throw new BadRequestException('This request has no login session for a ticket (log in with a token)');
    }
    const ticket = await this.tickets.issue({ userId: user.id, sessionId: user.sessionId });
    return { ticket, expiresInSeconds: TICKET_TTL_SECONDS };
  }

  /** Checks again that the user and the session are still valid (before a room is joined). */
  recheck(user: AuthUser): Promise<AuthUser> {
    return this.sessions.authenticate({ sub: user.id, sid: user.sessionId });
  }

  /** Which of these sessions can still be used (not ended, user active), in one query. */
  liveSessions(sessionIds: string[]): Promise<Set<string>> {
    return this.sessions.liveSessionIds(sessionIds);
  }

  /** The listener is called with the id of a session that was just logged out. */
  onSessionEnded(listener: (sessionId: string) => void): void {
    this.sessions.onSessionEnded(listener);
  }

  private async identify(handshake: Handshake): Promise<AuthUser> {
    const ticket = handshake.auth?.ticket;
    if (typeof ticket === 'string' && ticket.length > 0) {
      const owner = await this.tickets.consume(ticket);
      if (!owner) {
        throw new UnauthorizedException('Socket ticket is invalid, used or expired');
      }
      return this.sessions.authenticate({ sub: owner.userId, sid: owner.sessionId });
    }
    const token = this.bearer(handshake);
    if (!token) {
      throw new UnauthorizedException('Missing or invalid access token');
    }
    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token, { algorithms: ['HS256'] });
    } catch (error) {
      throw new UnauthorizedException(
        (error as Error).name === 'TokenExpiredError' ? 'Access token expired' : 'Missing or invalid access token',
      );
    }
    return this.sessions.authenticate(payload);
  }

  /** The token from the handshake's auth object, or an Authorization header (never the URL: it ends up in logs). */
  private bearer(handshake: Handshake): string | null {
    const fromAuth = handshake.auth?.token;
    const header = handshake.headers?.authorization;
    const raw = typeof fromAuth === 'string' ? fromAuth : typeof header === 'string' ? header : '';
    const token = raw.replace(/^Bearer\s+/i, '').trim();
    return token.length > 0 ? token : null;
  }
}
