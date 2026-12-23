import { UnprocessableEntityException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { PricingService } from '../pricing/pricing.service.js';
import type { RidesService } from '../trips/rides.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import { JoinRequestsService } from './join-requests.service.js';

const driver: AuthUser = { id: 20, role: Role.DRIVER, suspendedUntil: null };

/** The row of a pending join request, quoted earlier at 15% commission. */
const request = {
  id: 5,
  ride_id: 31,
  route_offer_id: null,
  rider_id: 12,
  driver_id: 20,
  initiated_by: 'RIDER',
  seats: 1,
  status: 'PENDING',
  expired: false,
  pickup_lat: 23.78,
  pickup_lng: 90.4,
  drop_lat: 23.79,
  drop_lng: 90.41,
  distance_m: 4000,
  quoted_fare_paisa: 12_000,
  ceiling_paisa: 20_000,
  pricing_snapshot: { fareRuleId: 4, predictedMinutes: 9, commissionBps: 1500 },
};

function setup(
  currentBps: number,
  users: { id: number; suspended_until: Date | null }[] = [
    { id: 12, suspended_until: null },
    { id: 20, suspended_until: null },
  ],
  pending = request as Record<string, unknown>,
) {
  const assertOffered = vi.fn().mockResolvedValue(undefined);
  // The route read before the transaction, for the flood check.
  const preflight = vi.fn(async () => [
    { vehicleType: 'BIKE', pickupLat: '23.78', pickupLng: '90.4', dropLat: '23.79', dropLng: '90.41' },
  ]);
  const query = vi.fn((sql: string, _params?: unknown[]) => {
    if (sql.includes('FROM join_requests WHERE id')) {
      return { records: [pending] };
    }
    if (sql.includes('UPDATE join_requests')) {
      return { records: [{ ...request, status: 'ACCEPTED' }] };
    }
    if (sql.includes('FROM users')) {
      return { records: users };
    }
    return { records: [] };
  });
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const ridesService = {
    findLiveSeat: vi.fn().mockResolvedValue(null),
    lockRides: vi.fn().mockResolvedValue([
      { id: 31, is_shared: true, status: 'IN_PROGRESS', seats_free: 2, driver_id: 20 },
    ]),
    insertSeat: vi.fn().mockResolvedValue({ id: 40, rider_id: 12, status: 'CONFIRMED', seats: 1 }),
    takeSeats: vi.fn(),
  };
  const rideChanged = vi.fn().mockResolvedValue(undefined);
  const joinRequestChanged = vi.fn();
  const service = new JoinRequestsService(
    ridesService as unknown as RidesService,
    { commissionBps: currentBps } as unknown as PricingService,
    { createQueryRunner: () => runner, query: preflight } as unknown as DataSource,
    { get: (_key: string, fallback: unknown) => fallback } as unknown as ConfigService,
    { assertOffered } as never,
    { rideChanged, joinRequestChanged } as unknown as RealtimeService,
    { genderOf: vi.fn().mockResolvedValue(null), assertMayJoin: vi.fn() } as never, // R16
  );
  return { service, ridesService, rideChanged, joinRequestChanged, runner, query, assertOffered, preflight };
}

describe('JoinRequestsService.respondJoinRequest: the commission rate is locked when the seat is joined (S3)', () => {
  it('keeps the rate stored with the request (the quote), not the rate at accept time', async () => {
    const { service, ridesService } = setup(1200);

    await service.respondJoinRequest(5, driver, true);

    const seat = ridesService.insertSeat.mock.calls[0][1];
    expect(seat.pricingSnapshot).toEqual({ fareRuleId: 4, predictedMinutes: 9, commissionBps: 1500 });
    expect(seat.farePaisa).toBe(12_000);
    expect(seat.joinRequestId).toBe(5);
  });

  it('falls back to the current rate when the request carries none', async () => {
    const { service, ridesService } = setup(1200, undefined, { ...request, pricing_snapshot: { fareRuleId: 4 } });

    await service.respondJoinRequest(5, driver, true);

    expect(ridesService.insertSeat.mock.calls[0][1].pricingSnapshot.commissionBps).toBe(1200);
  });

  it('does not change the quoted request snapshot object', async () => {
    const { service } = setup(900);
    await service.respondJoinRequest(5, driver, true);
    expect(request.pricing_snapshot.commissionBps).toBe(1500);
  });
});

describe('JoinRequestsService.respondJoinRequest: suspension and realtime', () => {
  const until = new Date(Date.now() + 86_400_000);

  it('refuses a suspended answering driver, checking their locked row, and takes no seat', async () => {
    const { service, ridesService, query } = setup(1500, [
      { id: 12, suspended_until: null },
      { id: 20, suspended_until: until },
    ]);

    await expect(service.respondJoinRequest(5, driver, true)).rejects.toThrow(/Your account is suspended/);

    const lock = query.mock.calls.find(([sql]) => String(sql).includes('FROM users'))!;
    expect(String(lock[0])).toMatch(/ORDER BY id\s+FOR SHARE/);
    expect(lock[1]).toEqual([[12, 20]]);
    expect(ridesService.insertSeat).not.toHaveBeenCalled();
  });

  it('refuses when the requesting rider was suspended in the meantime', async () => {
    const { service, ridesService } = setup(1500, [
      { id: 12, suspended_until: until },
      { id: 20, suspended_until: null },
    ]);

    await expect(service.respondJoinRequest(5, driver, true)).rejects.toThrow(/rider's account is suspended/);
    expect(ridesService.insertSeat).not.toHaveBeenCalled();
  });

  it('refuses a suspended invited rider answering a driver invite', async () => {
    const invite = { ...request, initiated_by: 'DRIVER' };
    const rider: AuthUser = { id: 12, role: Role.RIDER, suspendedUntil: null };
    const { service, ridesService } = setup(1500, [
      { id: 12, suspended_until: until },
      { id: 20, suspended_until: null },
    ], invite);

    await expect(service.respondJoinRequest(5, rider, true)).rejects.toThrow(/Your account is suspended/);
    expect(ridesService.insertSeat).not.toHaveBeenCalled();
  });

  it('refuses when the inviting driver was suspended in the meantime', async () => {
    const invite = { ...request, initiated_by: 'DRIVER' };
    const rider: AuthUser = { id: 12, role: Role.RIDER, suspendedUntil: null };
    const { service } = setup(1500, [
      { id: 12, suspended_until: null },
      { id: 20, suspended_until: until },
    ], invite);

    await expect(service.respondJoinRequest(5, rider, true)).rejects.toThrow(/driver's account is suspended/);
  });

  it('lets a decline through even for a suspended user', async () => {
    const { service, query } = setup(1500, [{ id: 20, suspended_until: until }]);

    await expect(service.respondJoinRequest(5, driver, false)).resolves.toMatchObject({ id: 5 });
    expect(query.mock.calls.some(([sql]) => String(sql).includes('FROM users'))).toBe(false);
  });

  it('sends a ride hint after the commit of an accept, and none when it fails', async () => {
    const ok = setup(1500);
    await ok.service.respondJoinRequest(5, driver, true);
    expect(ok.rideChanged).toHaveBeenCalledWith(31);
    expect(ok.joinRequestChanged).toHaveBeenCalledWith(5, 12, 20); // the rider hears the answer at once
    expect(ok.runner.commitTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      ok.rideChanged.mock.invocationCallOrder[0],
    );

    const bad = setup(1500, [{ id: 20, suspended_until: until }]);
    await expect(bad.service.respondJoinRequest(5, driver, true)).rejects.toThrow();
    expect(bad.rideChanged).not.toHaveBeenCalled();
    expect(bad.joinRequestChanged).not.toHaveBeenCalled();
  });

  it('checks the flood rules again on accept, with the ride vehicle type and the rider route', async () => {
    const { service, assertOffered } = setup(1500);
    await service.respondJoinRequest(5, driver, true);
    expect(assertOffered).toHaveBeenCalledWith('BIKE', { lat: 23.78, lng: 90.4 }, { lat: 23.79, lng: 90.41 });
  });

  it('refuses the accept with 422 when a rule appeared since the request, and takes no seat', async () => {
    const { service, assertOffered, ridesService, runner } = setup(1500);
    assertOffered.mockRejectedValue(new UnprocessableEntityException('Deep water reported on the route near X'));
    await expect(service.respondJoinRequest(5, driver, true)).rejects.toThrow('Deep water reported');
    expect(ridesService.insertSeat).not.toHaveBeenCalled();
    expect(runner.startTransaction).not.toHaveBeenCalled();
  });

  it('does not check the route when the request is declined', async () => {
    const { service, assertOffered } = setup(1500);
    await service.respondJoinRequest(5, driver, false);
    expect(assertOffered).not.toHaveBeenCalled();
  });
});
