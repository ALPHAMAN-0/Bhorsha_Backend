import { ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { DriversService } from '../fleet/drivers.service.js';
import type { FloodRouteCheck } from '../flood/flood-route-check.service.js';
import type { PricingService } from '../pricing/pricing.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import { RideInvitesService } from './ride-invites.service.js';

function setup(driverUntil: Date | null) {
  const query = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.includes('FROM users')) {
      return [{ id: 20, suspended_until: driverUntil }];
    }
    if (sql.includes('FOR NO KEY UPDATE') && sql.includes('FROM rides')) {
      return [{ id: 31, driverId: 20, status: 'IN_PROGRESS', vehicleType: 'CAR', isShared: true, seatsFree: 2 }];
    }
    if (sql.includes('FROM rides r')) {
      return [
        {
          status: 'REQUESTED', vehicleType: 'CAR', riderId: 12, seats: 1,
          pickupLat: '23.780000', pickupLng: '90.406000', dropLat: '23.79', dropLng: '90.41',
          distanceM: 4000, pickupKm: '1.20',
        },
      ];
    }
    if (sql.includes('INSERT INTO join_requests')) {
      return [{ id: 9, rideId: 31, riderId: 12, initiatedBy: 'DRIVER', seats: 1, distanceM: 4000,
        quotedFarePaisa: '12000', ceilingPaisa: '20000', status: 'PENDING', expiresAt: new Date() }];
    }
    return [];
  });
  const priceTrip = vi.fn().mockResolvedValue({ farePaisa: 12_000, ceilingPaisa: 20_000, snapshot: {} });
  const findMe = vi.fn().mockResolvedValue({});
  const assertOffered = vi.fn().mockResolvedValue(undefined);
  const route = {
    vehicleType: 'CAR', pickupLat: '23.780000', pickupLng: '90.406000', dropLat: '23.790000', dropLng: '90.410000',
  };
  const joinRequestChanged = vi.fn();
  const service = new RideInvitesService(
    { findMe } as unknown as DriversService,
    { priceTrip } as unknown as PricingService,
    {
      query: async () => [route],
      transaction: async (work: (m: unknown) => unknown) => work({ query }),
    } as unknown as DataSource,
    { assertOffered } as unknown as FloodRouteCheck,
    { joinRequestChanged } as unknown as RealtimeService,
  );
  return { service, priceTrip, query, assertOffered, joinRequestChanged };
}

describe('RideInvitesService.invite', () => {
  it('refuses a suspended inviting driver, reading their locked user row, and invites nobody', async () => {
    const { service, query } = setup(new Date(Date.now() + 86_400_000));

    await expect(service.invite(20, 31, { waitingRideId: 40 } as never)).rejects.toBeInstanceOf(ForbiddenException);

    const lock = query.mock.calls.find(([sql]) => sql.includes('FROM users'))!;
    expect(lock[0]).toContain('FOR SHARE');
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO join_requests'))).toBe(false);
  });

  it('tells the invited rider at once: an invite lasts seconds', async () => {
    const { service, joinRequestChanged } = setup(null);
    await service.invite(20, 31, { waitingRideId: 40 } as never);
    expect(joinRequestChanged).toHaveBeenCalledExactlyOnceWith(9, 12, 20);
  });

  it('prices the shared fare at the invited rider pickup, so surge is local', async () => {
    const { service, priceTrip } = setup(null);

    await service.invite(20, 31, { waitingRideId: 40 } as never);

    expect(priceTrip).toHaveBeenCalledWith('CAR', 4000, true, { pickup: { lat: 23.78, lng: 90.406 } });
  });

  it('checks the flood rules for the ride vehicle type on the invited rider route', async () => {
    const { service, assertOffered } = setup(null);

    await service.invite(20, 31, { waitingRideId: 40 } as never);

    expect(assertOffered).toHaveBeenCalledWith('CAR', { lat: 23.78, lng: 90.406 }, { lat: 23.79, lng: 90.41 });
  });

  it('refuses with 422 and the reason when a rule bans the vehicle type there, and invites nobody', async () => {
    const { service, assertOffered, query } = setup(null);
    assertOffered.mockRejectedValue(new UnprocessableEntityException('Deep water reported on the route near X'));

    await expect(service.invite(20, 31, { waitingRideId: 40 } as never)).rejects.toThrow(
      'Deep water reported on the route near X',
    );
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO join_requests'))).toBe(false);
  });
});
