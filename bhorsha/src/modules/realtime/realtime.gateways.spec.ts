import { UnauthorizedException, type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { Test } from '@nestjs/testing';
import { io, type Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { Role } from '../identity/entities/user.entity.js';
import { SessionsService } from '../identity/sessions.service.js';
import { DriverGateway, OpsGateway, RiderGateway } from './realtime.gateways.js';
import { RealtimeService } from './realtime.service.js';
import { RideAccessService } from './ride-access.service.js';
import { SocketAuthService } from './socket-auth.service.js';
import { SocketHubService } from './socket-hub.service.js';
import { InMemoryTicketStore, TICKET_STORE } from './ticket-store.js';

/**
 * Boots the three real gateways on a real port and connects with socket.io-client. The database is
 * a fake: users, sessions and rides are tables in memory.
 */
const SECRET = 'test-secret-test-secret-test-secret-32';
const SID = (n: number) => `1b4e28ba-2fa1-11d2-883f-0016d3cca4${String(n).padStart(2, '0')}`;

const users: Record<number, { role: Role; active: boolean; sessionEnded: boolean }> = {
  3: { role: Role.RIDER, active: true, sessionEnded: false }, // rider on ride 8
  4: { role: Role.RIDER, active: true, sessionEnded: false }, // co-rider on ride 8
  6: { role: Role.RIDER, active: true, sessionEnded: false }, // rider of another ride
  5: { role: Role.DRIVER, active: true, sessionEnded: false }, // driver of ride 8
  7: { role: Role.DRIVER, active: true, sessionEnded: false }, // other driver
  2: { role: Role.SUPPORT, active: true, sessionEnded: false },
  1: { role: Role.ADMIN, active: true, sessionEnded: false },
};
const rides: Record<number, { status: string; version: number; driverId: number | null; riders: number[] }> = {
  8: { status: 'IN_PROGRESS', version: 4, driverId: 5, riders: [3, 4] },
  9: { status: 'ACCEPTED', version: 2, driverId: 7, riders: [6] },
  10: { status: 'COMPLETED', version: 9, driverId: 5, riders: [3] },
};

const endListeners: ((sessionId: string) => void)[] = [];
const fakeSessions = {
  onSessionEnded: (listener: (sessionId: string) => void) => void endListeners.push(listener),
  liveSessionIds: async (ids: string[]) =>
    new Set(ids.filter((id) => Object.entries(users).some(([n, u]) => SID(Number(n)) === id && u.active && !u.sessionEnded))),
  authenticate: async (payload: { sub?: number; sid?: string }) => {
    const user = users[Number(payload.sub)];
    if (!user || !user.active) {
      throw new UnauthorizedException('Account not found or deactivated');
    }
    if (user.sessionEnded) {
      throw new UnauthorizedException('This login was ended');
    }
    return { id: Number(payload.sub), role: user.role, suspendedUntil: null, sessionId: payload.sid };
  },
};

const fakeDataSource = {
  query: async (sql: string, params: number[]) => {
    if (sql.startsWith('SELECT status, version FROM rides')) {
      const ride = rides[params[0]];
      return ride ? [{ status: ride.status, version: ride.version }] : [];
    }
    if (sql.includes('AS riders')) {
      const ride = rides[params[0]];
      return ride ? [{ status: ride.status, driverId: ride.driverId, riders: ride.riders }] : [];
    }
    if (sql.includes('FROM rides r')) {
      const [rideId, userId] = params;
      const ride = rides[rideId];
      return ride
        ? [
            {
              rideId,
              status: ride.status,
              version: ride.version,
              driverId: ride.driverId,
              isDriver: ride.driverId === userId,
              isPassenger: ride.riders.includes(userId),
            },
          ]
        : [];
    }
    return [];
  },
};

describe('Socket.IO gateways (integration)', () => {
  let app: INestApplication;
  let url: string;
  let jwt: JwtService;
  let realtime: RealtimeService;
  let auth: SocketAuthService;
  let hub: SocketHubService;
  const open: Socket[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        RealtimeService,
        RideAccessService,
        SocketAuthService,
        SocketHubService,
        { provide: RateLimiter, useFactory: () => new RateLimiter() },
        DriverGateway,
        RiderGateway,
        OpsGateway,
        { provide: JwtService, useValue: new JwtService({ secret: SECRET, signOptions: { algorithm: 'HS256' } }) },
        { provide: SessionsService, useValue: fakeSessions },
        { provide: DataSource, useValue: fakeDataSource },
        { provide: TICKET_STORE, useValue: new InMemoryTicketStore() },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useWebSocketAdapter(new IoAdapter(app));
    await app.listen(0);
    url = (await app.getUrl()).replace('[::1]', 'localhost');
    jwt = module.get(JwtService);
    realtime = module.get(RealtimeService);
    auth = module.get(SocketAuthService);
    hub = module.get(SocketHubService);
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    for (const socket of open.splice(0)) {
      socket.disconnect();
    }
    for (const user of Object.values(users)) {
      Object.assign(user, { active: true, sessionEnded: false });
    }
    rides[8].riders = [3, 4];
    rides[8].driverId = 5;
    rides[8].status = 'IN_PROGRESS';
  });

  const tokenFor = (id: number) => jwt.signAsync({ sub: id, role: users[id].role, sid: SID(id) });

  /** Connects and resolves with the socket, or rejects with the refusal message. */
  function connect(namespace: string, authPayload: Record<string, unknown>): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = io(`${url}${namespace}`, { auth: authPayload, transports: ['websocket'], reconnection: false, forceNew: true });
      open.push(socket);
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', (error) => reject(error));
    });
  }
  const asUser = async (namespace: string, id: number) => connect(namespace, { token: await tokenFor(id) });
  const join = (socket: Socket, payload: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => socket.emit('ride:join', payload, resolve));
  const nextEvent = <T>(socket: Socket, event: string) => new Promise<T>((resolve) => socket.once(event, resolve));
  /** Resolves true if the event arrives within the wait. */
  const arrives = (socket: Socket, event: string, ms = 150) =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      socket.once(event, () => {
        clearTimeout(timer);
        resolve(true);
      });
    });

  describe('handshake', () => {
    it('lets a driver into /driver, a rider into /rider and staff into /ops', async () => {
      expect((await asUser('/driver', 5)).connected).toBe(true);
      expect((await asUser('/rider', 3)).connected).toBe(true);
      expect((await asUser('/ops', 2)).connected).toBe(true);
      expect((await asUser('/ops', 1)).connected).toBe(true);
    });

    it('refuses a missing or invalid token', async () => {
      await expect(connect('/rider', {})).rejects.toThrow('Missing or invalid access token');
      await expect(connect('/rider', { token: 'nope' })).rejects.toThrow('Missing or invalid access token');
    });

    it('refuses a revoked session and a deactivated user', async () => {
      users[3].sessionEnded = true;
      await expect(asUser('/rider', 3)).rejects.toThrow('This login was ended');
      users[3].sessionEnded = false;
      users[3].active = false;
      await expect(asUser('/rider', 3)).rejects.toThrow('deactivated');
    });

    it('refuses the wrong role: a rider or a driver on /ops, a rider on /driver, a driver on /rider', async () => {
      await expect(asUser('/ops', 3)).rejects.toThrow('cannot use this socket namespace');
      await expect(asUser('/ops', 5)).rejects.toThrow('cannot use this socket namespace');
      await expect(asUser('/driver', 3)).rejects.toThrow('cannot use this socket namespace');
      await expect(asUser('/rider', 5)).rejects.toThrow('cannot use this socket namespace');
    });

    it('accepts a ticket once, and refuses it the second time', async () => {
      const { ticket } = await auth.issueTicket({ id: 3, role: Role.RIDER, suspendedUntil: null, sessionId: SID(3) });
      expect((await connect('/rider', { ticket })).connected).toBe(true);
      await expect(connect('/rider', { ticket })).rejects.toThrow('invalid, used or expired');
    });

    it('refuses a ticket after the session ended', async () => {
      const { ticket } = await auth.issueTicket({ id: 3, role: Role.RIDER, suspendedUntil: null, sessionId: SID(3) });
      users[3].sessionEnded = true;
      await expect(connect('/rider', { ticket })).rejects.toThrow('This login was ended');
    });
  });

  describe('ride rooms', () => {
    it('lets a passenger and the driver join their ride and then hear its updates', async () => {
      const rider = await asUser('/rider', 3);
      const driver = await asUser('/driver', 5);
      expect(await join(rider, { rideId: 8 })).toEqual({ ok: true, rideId: 8, status: 'IN_PROGRESS', version: 4 });
      expect(await join(driver, { rideId: 8 })).toMatchObject({ ok: true });
      const riderHeard = nextEvent<Record<string, unknown>>(rider, 'ride:updated');
      const driverHeard = nextEvent<Record<string, unknown>>(driver, 'ride:updated');
      realtime.rideUpdated(8, 'COMPLETED', 5);
      expect(await riderHeard).toMatchObject({ rideId: 8, status: 'COMPLETED', version: 5 });
      expect(await driverHeard).toMatchObject({ rideId: 8, version: 5 });
    });

    it('refuses an outsider, another ride\'s driver, and a ride that does not exist, with one answer', async () => {
      const stranger = await asUser('/rider', 6);
      const otherDriver = await asUser('/driver', 7);
      const answer = { ok: false, error: 'You cannot follow this ride' };
      expect(await join(stranger, { rideId: 8 })).toEqual(answer);
      expect(await join(otherDriver, { rideId: 8 })).toEqual(answer);
      expect(await join(stranger, { rideId: 999 })).toEqual(answer);
    });

    it('refuses a finished ride', async () => {
      const rider = await asUser('/rider', 3);
      expect(await join(rider, { rideId: 10 })).toMatchObject({ ok: false });
    });

    it('an outsider hears nothing of a ride they did not join', async () => {
      const stranger = await asUser('/rider', 6);
      await join(stranger, { rideId: 8 });
      const heard = arrives(stranger, 'ride:updated');
      realtime.rideUpdated(8, 'COMPLETED', 5);
      expect(await heard).toBe(false);
    });

    it.each([
      ['no payload', undefined],
      ['a string', 'eight'],
      ['no rideId', {}],
      ['a text rideId', { rideId: '8' }],
      ['a fraction', { rideId: 8.5 }],
      ['zero', { rideId: 0 }],
      ['a negative number', { rideId: -1 }],
    ])('rejects %s without joining', async (_name, payload) => {
      const rider = await asUser('/rider', 3);
      expect(await join(rider, payload)).toMatchObject({ ok: false });
    });

    it('survives a join message with no acknowledgement callback', async () => {
      const rider = await asUser('/rider', 3);
      rider.emit('ride:join', { rideId: 8 });
      expect(await join(rider, { rideId: 8 })).toMatchObject({ ok: true });
    });

    it('refuses a join after the session ended, and closes the socket', async () => {
      const rider = await asUser('/rider', 3);
      users[3].sessionEnded = true;
      const closed = new Promise((resolve) => rider.once('disconnect', resolve));
      expect(await join(rider, { rideId: 8 })).toEqual({ ok: false, error: 'This login was ended' });
      await closed;
      expect(rider.connected).toBe(false);
    });

    it('ride:leave stops the updates', async () => {
      const rider = await asUser('/rider', 3);
      await join(rider, { rideId: 8 });
      const left = await new Promise((resolve) => rider.emit('ride:leave', { rideId: 8 }, resolve));
      expect(left).toEqual({ ok: true, rideId: 8 });
      const heard = arrives(rider, 'ride:updated');
      realtime.rideUpdated(8, 'COMPLETED', 5);
      expect(await heard).toBe(false);
    });

    it('/ops has no ride rooms to join', async () => {
      const ops = await asUser('/ops', 2);
      expect(await new Promise((resolve) => { ops.emit('ride:join', { rideId: 8 }, resolve); setTimeout(() => resolve('no answer'), 150); })).toBe('no answer');
    });
  });

  describe('events', () => {
    it('sends driver:location to everyone in the ride room (co-riders get only the driver position)', async () => {
      const rider = await asUser('/rider', 3);
      const coRider = await asUser('/rider', 4);
      const otherRide = await asUser('/rider', 6);
      await join(rider, { rideId: 8 });
      await join(coRider, { rideId: 8 });
      await join(otherRide, { rideId: 9 });
      const at = new Date('2026-12-08T10:00:00Z');
      const mine = nextEvent<Record<string, unknown>>(rider, 'driver:location');
      const theirs = nextEvent<Record<string, unknown>>(coRider, 'driver:location');
      const other = arrives(otherRide, 'driver:location');
      realtime.driverLocation(5, [8], 23.78, 90.4, at);
      const expected = { driverId: 5, rideId: 8, lat: 23.78, lng: 90.4, at: at.toISOString() };
      expect(await mine).toEqual(expected);
      expect(await theirs).toEqual(expected);
      expect(await other).toBe(false);
    });

    it('sends every location and ride update to /ops', async () => {
      const ops = await asUser('/ops', 2);
      const location = nextEvent<Record<string, unknown>>(ops, 'driver:location');
      const updated = nextEvent<Record<string, unknown>>(ops, 'ride:updated');
      realtime.driverLocation(5, [8], 23.78, 90.4);
      realtime.rideUpdated(8, 'ARRIVED', 6);
      expect(await location).toMatchObject({ driverId: 5, rideId: 8 });
      expect(await updated).toMatchObject({ rideId: 8, status: 'ARRIVED', version: 6 });
    });

    it('sends an offer to the driver\'s own room only', async () => {
      const driver = await asUser('/driver', 5);
      const other = await asUser('/driver', 7);
      const offer = nextEvent<Record<string, unknown>>(driver, 'ride:offer');
      const otherOffer = arrives(other, 'ride:offer');
      realtime.offerToDriver(5, { rideId: 11, expiresInSeconds: 12 });
      expect(await offer).toEqual({ rideId: 11, expiresInSeconds: 12 });
      expect(await otherOffer).toBe(false);
    });

    it('does not send driver events to a rider socket or the other way round', async () => {
      const rider = await asUser('/rider', 3);
      const heard = arrives(rider, 'ride:offer');
      realtime.offerToDriver(3, { rideId: 11 });
      expect(await heard).toBe(false);
    });
  });

  describe('sockets whose right to a ride room ended', () => {
    it('a rider whose seat was cancelled is taken out of the room: told ride:left, no more driver:location', async () => {
      const rider = await asUser('/rider', 3);
      const coRider = await asUser('/rider', 4);
      await join(rider, { rideId: 8 });
      await join(coRider, { rideId: 8 });
      rides[8].riders = [4]; // rider 3 dropped off / cancelled / no-show, the shared ride goes on
      const told = nextEvent<Record<string, unknown>>(rider, 'ride:left');
      await realtime.rideChanged(8);
      expect(await told).toEqual({ rideId: 8 });
      const stillHears = nextEvent<Record<string, unknown>>(coRider, 'driver:location');
      const noMore = arrives(rider, 'driver:location');
      realtime.driverLocation(5, [8], 23.78, 90.4);
      expect(await stillHears).toMatchObject({ driverId: 5, rideId: 8 });
      expect(await noMore).toBe(false);
    });

    it('a replaced driver leaves the room and the new driver can join', async () => {
      const oldDriver = await asUser('/driver', 5);
      await join(oldDriver, { rideId: 8 });
      rides[8].driverId = 7;
      const told = nextEvent(oldDriver, 'ride:left');
      await realtime.rideChanged(8);
      await told;
      const heard = arrives(oldDriver, 'ride:updated');
      realtime.rideUpdated(8, 'IN_PROGRESS', 9);
      expect(await heard).toBe(false);
      const newDriver = await asUser('/driver', 7);
      expect(await join(newDriver, { rideId: 8 })).toMatchObject({ ok: true });
    });

    it('everyone is taken out once the ride is over, after they heard the final update', async () => {
      const rider = await asUser('/rider', 3);
      await join(rider, { rideId: 8 });
      rides[8].status = 'COMPLETED';
      const final = nextEvent<Record<string, unknown>>(rider, 'ride:updated');
      const told = nextEvent(rider, 'ride:left');
      await realtime.rideChanged(8);
      expect(await final).toMatchObject({ rideId: 8, status: 'COMPLETED' });
      await told;
    });

    it('the periodic check disconnects sockets whose session ended or whose user was deactivated', async () => {
      const ended = await asUser('/rider', 3);
      const deactivated = await asUser('/driver', 5);
      const fine = await asUser('/rider', 4);
      const ops = await asUser('/ops', 2);
      users[3].sessionEnded = true;
      users[5].active = false;
      const gone = [new Promise((r) => ended.once('disconnect', r)), new Promise((r) => deactivated.once('disconnect', r))];
      await hub.checkSessions();
      await Promise.all(gone);
      expect(ended.connected).toBe(false);
      expect(deactivated.connected).toBe(false);
      expect(fine.connected).toBe(true);
      expect(ops.connected).toBe(true);
    });

    it('a logout closes that session\'s sockets at once, on every namespace', async () => {
      const first = await asUser('/rider', 3);
      const second = await asUser('/rider', 3);
      const other = await asUser('/rider', 4);
      const closed = [new Promise((r) => first.once('disconnect', r)), new Promise((r) => second.once('disconnect', r))];
      endListeners.forEach((listener) => listener(SID(3)));
      await Promise.all(closed);
      expect(other.connected).toBe(true);
    });
  });

  describe('room request limits', () => {
    it('refuses ride:join / ride:leave beyond 20 per 10 seconds on one socket, and other sockets are not affected', async () => {
      const rider = await asUser('/rider', 3);
      const other = await asUser('/rider', 4);
      for (let i = 0; i < 20; i++) {
        expect(await join(rider, { rideId: 8 })).toMatchObject({ ok: true });
      }
      expect(await join(rider, { rideId: 8 })).toMatchObject({ ok: false, error: expect.stringContaining('Too many') });
      const left = await new Promise<Record<string, unknown>>((resolve) => rider.emit('ride:leave', { rideId: 8 }, resolve));
      expect(left).toMatchObject({ ok: false });
      expect(await join(other, { rideId: 8 })).toMatchObject({ ok: true });
    });
  });
});
