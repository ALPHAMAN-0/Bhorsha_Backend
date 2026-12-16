import { HttpException, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Namespace, Socket } from 'socket.io';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { JoinRideDto } from './dto/join-ride.dto.js';
import { RealtimeService, type SocketKind, driverRoom, opsRoom, rideRoom, riderRoom } from './realtime.service.js';
import { RideAccessService } from './ride-access.service.js';
import { SocketAuthService } from './socket-auth.service.js';

/** Who may open each namespace. */
export const NAMESPACE_ROLES: Record<SocketKind, Role[]> = {
  driver: [Role.DRIVER],
  rider: [Role.RIDER],
  ops: [Role.SUPPORT, Role.ADMIN],
};

type Ack = (answer: Record<string, unknown>) => void;
const TERMINAL = new Set(['COMPLETED', 'CANCELLED']);

/** ride:join and ride:leave together: at most 20 per socket in 10 seconds, then they are refused. */
export const ROOM_REQUESTS_PER_WINDOW = 20;
export const ROOM_REQUEST_WINDOW_MS = 10_000;
/** The backstop for sessions that ended without the socket layer being told. */
export const SESSION_CHECK_EVERY_MS = 60_000;

/**
 * The behaviour of the three namespaces (the gateways only name them): the handshake check, the
 * personal rooms, and the ride:join / ride:leave messages. Socket messages are hints and room
 * requests only; every command stays on REST (README §10).
 */
@Injectable()
export class SocketHubService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SocketHubService.name);
  private readonly namespaces = new Map<SocketKind, Namespace>();
  private readonly sessionCheck = new IntervalJob('SocketSessionCheck', SESSION_CHECK_EVERY_MS, () => this.checkSessions());

  constructor(
    @Inject(SocketAuthService) private readonly auth: SocketAuthService,
    @Inject(RideAccessService) private readonly rides: RideAccessService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  onModuleInit(): void {
    // A logout closes that session's sockets at once; the check every minute catches the other ways
    // a session ends (another device, a reused refresh token, a deactivated account).
    this.auth.onSessionEnded((sessionId) => void this.disconnectSession(sessionId));
    this.sessionCheck.start();
  }

  onModuleDestroy(): void {
    this.sessionCheck.stop();
  }

  /** Closes every socket of this login session, on every namespace and API instance. Never throws. */
  async disconnectSession(sessionId: string): Promise<void> {
    try {
      for (const namespace of this.namespaces.values()) {
        for (const socket of await namespace.fetchSockets()) {
          if ((socket.data.user as AuthUser | undefined)?.sessionId === sessionId) {
            socket.disconnect(true);
          }
        }
      }
    } catch (error) {
      this.logger.warn(`Sockets of an ended session not closed: ${(error as Error).message}`);
    }
  }

  /** Closes the sockets whose session ended or whose user was deactivated: one query for all. Never throws. */
  async checkSessions(): Promise<void> {
    try {
      const sockets = (await Promise.all([...this.namespaces.values()].map((namespace) => namespace.fetchSockets()))).flat();
      const ids = new Set<string>();
      for (const socket of sockets) {
        const sessionId = (socket.data.user as AuthUser | undefined)?.sessionId;
        if (sessionId) {
          ids.add(sessionId);
        }
      }
      const live = await this.auth.liveSessions([...ids]);
      for (const socket of sockets) {
        const sessionId = (socket.data.user as AuthUser | undefined)?.sessionId;
        if (sessionId && !live.has(sessionId)) {
          socket.disconnect(true);
        }
      }
    } catch (error) {
      this.logger.warn(`Socket sessions not checked: ${(error as Error).message}`);
    }
  }

  attach(kind: SocketKind, namespace: Namespace): void {
    this.namespaces.set(kind, namespace);
    this.realtime.register(kind, namespace);
    namespace.use((socket, next) => {
      this.auth
        .authenticate(socket.handshake, NAMESPACE_ROLES[kind])
        .then((user) => {
          socket.data.user = user;
          next();
        })
        .catch((error: unknown) => {
          const refusal = new Error(error instanceof Error ? error.message : 'Unauthorized') as Error & {
            data?: unknown;
          };
          refusal.data = { status: error instanceof HttpException ? error.getStatus() : 401 };
          next(refusal);
        });
    });
    namespace.on('connection', (socket) => this.onConnection(kind, socket));
  }

  private onConnection(kind: SocketKind, socket: Socket): void {
    const user = socket.data.user as AuthUser;
    if (kind === 'driver') {
      void socket.join(driverRoom(user.id)); // the offers of S10 arrive here
    } else if (kind === 'rider') {
      void socket.join(riderRoom(user.id)); // their chat messages (R14) arrive here
    } else if (kind === 'ops') {
      void socket.join(opsRoom());
      return; // ops sees every ride through ops:{city}; it has no ride rooms to join
    }
    const limitKey = `socket:${socket.id}`;
    socket.on('disconnect', () => this.limiter.reset(limitKey));
    const allowed = (ack?: Ack): boolean => {
      const result = this.limiter.hit(limitKey, ROOM_REQUESTS_PER_WINDOW, ROOM_REQUEST_WINDOW_MS);
      if (!result.allowed && typeof ack === 'function') {
        ack({ ok: false, error: 'Too many room requests: slow down', retryAfterSeconds: result.retryAfterSeconds });
      }
      return result.allowed;
    };
    socket.on('ride:join', (payload: unknown, ack?: Ack) => {
      if (allowed(ack)) {
        void this.joinRide(socket, user, payload, ack);
      }
    });
    socket.on('ride:leave', (payload: unknown, ack?: Ack) => {
      if (allowed(ack)) {
        void this.leaveRide(socket, payload, ack);
      }
    });
  }

  async joinRide(socket: Pick<Socket, 'join' | 'disconnect'>, user: AuthUser, payload: unknown, ack?: Ack): Promise<void> {
    const reply: Ack = typeof ack === 'function' ? ack : () => undefined;
    try {
      const dto = await this.parse(payload);
      if (typeof dto === 'string') {
        return reply({ ok: false, error: dto });
      }
      try {
        await this.auth.recheck(user); // a session ended since the handshake joins nothing
      } catch (error) {
        reply({ ok: false, error: (error as Error).message });
        socket.disconnect(true);
        return;
      }
      const access = await this.rides.asMember(user.id, dto.rideId);
      // One answer for "no such ride" and "not your ride", so a stranger learns nothing.
      if (!access || TERMINAL.has(access.status)) {
        return reply({ ok: false, error: 'You cannot follow this ride' });
      }
      await socket.join(rideRoom(dto.rideId));
      reply({ ok: true, rideId: dto.rideId, status: access.status, version: Number(access.version) });
    } catch (error) {
      this.logger.warn(`ride:join failed: ${(error as Error).message}`);
      reply({ ok: false, error: 'Could not join the ride room' });
    }
  }

  private async leaveRide(socket: Pick<Socket, 'leave'>, payload: unknown, ack?: Ack): Promise<void> {
    const reply: Ack = typeof ack === 'function' ? ack : () => undefined;
    const dto = await this.parse(payload);
    if (typeof dto === 'string') {
      return reply({ ok: false, error: dto });
    }
    await socket.leave(rideRoom(dto.rideId));
    reply({ ok: true, rideId: dto.rideId });
  }

  /** The checked payload, or the first validation message. */
  private async parse(payload: unknown): Promise<JoinRideDto | string> {
    const dto = plainToInstance(JoinRideDto, payload && typeof payload === 'object' ? payload : {});
    const errors = await validate(dto, { whitelist: true });
    if (errors.length > 0) {
      return Object.values(errors[0].constraints ?? {})[0] ?? 'Invalid payload';
    }
    return dto;
  }
}
