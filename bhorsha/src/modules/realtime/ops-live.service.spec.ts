import 'reflect-metadata';
import type { DataSource } from 'typeorm';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { ROLES_KEY } from '../../common/decorators/roles.decorator.js';
import { Role } from '../identity/entities/user.entity.js';
import type { OpsLiveService as OpsLive } from './ops-live.service.js';
import { LIVE_RIDES_PREDICATE, OpsLiveService } from './ops-live.service.js';
import { RealtimeController } from './realtime.controller.js';

describe('OpsLiveService.snapshot', () => {
  it('returns the online drivers and the active rides of the default city', async () => {
    const drivers = [{ driverId: 5, lat: 23.78, lng: 90.4, lastLocationAt: new Date(), vehicleTypes: ['CAR'], rideId: 8, rideStatus: 'IN_PROGRESS' }];
    const rides = [{ rideId: 8, status: 'IN_PROGRESS', version: 4, vehicleType: 'CAR', driverId: 5, isShared: false, seatsFree: 2, createdAt: new Date() }];
    const query = vi.fn((sql: string) => (sql.includes('FROM driver_profiles') ? drivers : rides));
    const snapshot = await new OpsLiveService({ query } as unknown as DataSource).snapshot();
    expect(snapshot).toEqual({ city: 'dhaka', at: expect.any(String), drivers, rides });
  });

  it('reads only ONLINE drivers and only rides that are not finished', async () => {
    const query = vi.fn().mockResolvedValue([]);
    await new OpsLiveService({ query } as unknown as DataSource).snapshot();
    const sqls = query.mock.calls.map(([sql]) => sql as string).join('\n');
    expect(sqls).toContain("dp.status = 'ONLINE'");
    expect(sqls).toContain("status NOT IN ('COMPLETED', 'CANCELLED')");
  });

  it('joins the driver to every ride they are on, a handover included', async () => {
    const query = vi.fn().mockResolvedValue([]);
    await new OpsLiveService({ query } as unknown as DataSource).snapshot();
    const sql = query.mock.calls.map(([text]) => String(text)).find((text) => text.includes('FROM driver_profiles'))!;
    expect(sql).toContain("r.status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS', 'AWAITING_HANDOVER')");
  });

  it('reads the live rides with the predicate of the partial index of migration 1796630012000', async () => {
    const query = vi.fn().mockResolvedValue([]);
    await new OpsLiveService({ query } as unknown as DataSource).snapshot();
    const sql = query.mock.calls.map(([text]) => String(text)).find((text) => text.includes('FROM rides'))!;
    expect(sql).toContain(`WHERE ${LIVE_RIDES_PREDICATE}`);
  });

  it('is empty with nobody online', async () => {
    const query = vi.fn().mockResolvedValue([]);
    const snapshot = await new OpsLiveService({ query } as unknown as DataSource).snapshot();
    expect(snapshot.drivers).toEqual([]);
    expect(snapshot.rides).toEqual([]);
  });
});

/** The route handler itself, where Nest's metadata (@Roles) is stored. */
const handler = (name: keyof RealtimeController) => Object.getOwnPropertyDescriptor(RealtimeController.prototype, name)?.value as object;

describe('RealtimeController permissions', () => {
  it('GET /ops/live is for Support and Admin only (RolesGuard reads this)', () => {
    const roles = Reflect.getMetadata(ROLES_KEY, handler('live')) as Role[];
    expect([...roles].sort()).toEqual([Role.ADMIN, Role.SUPPORT]);
  });

  it('the ticket and driver-location routes are open to any logged-in user (ownership is checked in the service)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler('ticket'))).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, handler('driverLocation'))).toBeUndefined();
  });

  it('delegates to the services', async () => {
    const snapshot = vi.fn().mockResolvedValue({ drivers: [] });
    const issueTicket = vi.fn().mockResolvedValue({ ticket: 't' });
    const lastKnown = vi.fn().mockResolvedValue({ rideId: 8 });
    const controller = new RealtimeController(
      { issueTicket } as never,
      { snapshot } as unknown as OpsLive,
      { lastKnown } as never,
      new RateLimiter(),
    );
    const user = { id: 3, role: Role.RIDER, suspendedUntil: null };
    expect(await controller.ticket(user)).toEqual({ ticket: 't' });
    expect(await controller.live()).toEqual({ drivers: [] });
    expect(await controller.driverLocation(user, 8)).toEqual({ rideId: 8 });
    expect(lastKnown).toHaveBeenCalledWith(user, 8);
  });

  describe('POST /realtime/ticket limits', () => {
    const make = (now: () => number = () => 0) => {
      const issueTicket = vi.fn().mockResolvedValue({ ticket: 't' });
      const controller = new RealtimeController({ issueTicket } as never, {} as never, {} as never, new RateLimiter(now));
      return { controller, issueTicket };
    };
    const user = (id: number, sessionId: string) => ({ id, role: Role.RIDER, suspendedUntil: null, sessionId });

    it('allows 5 tickets a minute per session, the 6th is a 429 with Retry-After seconds', async () => {
      const { controller, issueTicket } = make();
      for (let i = 0; i < 5; i++) {
        await controller.ticket(user(3, 's1'));
      }
      await expect(controller.ticket(user(3, 's1'))).rejects.toMatchObject({
        status: 429,
        response: { details: { retryAfterSeconds: 60 } },
      });
      expect(issueTicket).toHaveBeenCalledTimes(5);
    });

    it('allows 10 tickets a minute per user across sessions', async () => {
      const { controller, issueTicket } = make();
      for (let i = 0; i < 10; i++) {
        await controller.ticket(user(3, `s${i % 2}-${Math.floor(i / 5)}`));
      }
      await expect(controller.ticket(user(3, 'fresh'))).rejects.toMatchObject({ status: 429 });
      await controller.ticket(user(4, 'other')); // another user is not affected
      expect(issueTicket).toHaveBeenCalledTimes(11);
    });

    it('lets the session ask again after the minute', async () => {
      let now = 0;
      const { controller } = make(() => now);
      for (let i = 0; i < 5; i++) {
        await controller.ticket(user(3, 's1'));
      }
      now = 60_000;
      await expect(controller.ticket(user(3, 's1'))).resolves.toEqual({ ticket: 't' });
    });
  });
});
