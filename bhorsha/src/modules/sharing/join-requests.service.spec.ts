import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { PricingService } from '../pricing/pricing.service.js';
import type { RidesService } from '../trips/rides.service.js';
import type { CreateJoinRequestDto } from './dto/create-join-request.dto.js';
import { JoinRequestsService } from './join-requests.service.js';

const rider: AuthUser = { id: 12, role: Role.RIDER, suspendedUntil: null };
const ask: CreateJoinRequestDto = {
  route_offer_id: 2,
  pickup_lat: 23.7808,
  pickup_lng: 90.4067,
  dropoff_lat: 23.7915,
  dropoff_lng: 90.415,
};

/** Offer 2 of driver 20, still OPEN and in time; rideStatus is the status of its ride, if any. */
function setup(rideStatus: string | null) {
  const query = vi.fn(async (sql: string) =>
    sql.includes('FROM route_offers o LEFT JOIN rides')
      ? [
          {
            id: 2,
            driver_id: 20,
            vehicle_type: 'CAR',
            seats_offered: 3,
            status: 'OPEN',
            expired: false,
            ride_id: rideStatus === null ? null : 31,
            ride_seats_free: rideStatus === null ? null : 2,
            ride_status: rideStatus,
          },
        ]
      : [],
  );
  // Reached only once the offer is found joinable: answers that the rider is busy, to stop there.
  const findLiveSeat = vi.fn(async () => ({ rideId: 77, rideStatus: 'IN_PROGRESS', joinRequestId: 5 }));
  const service = new JoinRequestsService(
    { findLiveSeat } as unknown as RidesService,
    {} as PricingService,
    { query } as unknown as DataSource,
    { get: (_key: string, fallback: unknown) => fallback } as unknown as ConfigService,
    { assertOffered: vi.fn() } as never,
    { rideChanged: vi.fn() } as never,
    { genderOf: vi.fn().mockResolvedValue(null), assertMayJoin: vi.fn() } as never, // R16
  );
  return { service, findLiveSeat };
}

describe('JoinRequestsService.findMyJoinRequests', () => {
  const at = new Date('2026-12-24T06:00:00Z');
  const row = {
    id: 5, ride_id: 31, route_offer_id: null, rider_id: 12, driver_id: 20, initiated_by: 'RIDER', seats: 1,
    pickup_lat: '23.78', pickup_lng: '90.40', drop_lat: '23.79', drop_lng: '90.41', distance_m: 4000,
    quoted_fare_paisa: 12_000, ceiling_paisa: 20_000, pricing_snapshot: {}, status: 'ACCEPTED',
    expires_at: at, decided_at: at, created_at: at,
  };

  it('says who asks and who drives, by first name and stars only', async () => {
    const query = vi.fn(async (sql: string) =>
      sql.includes('FROM users')
        ? [{ id: 12, first_name: 'Nusrat', rating: 4.5 }, { id: 20, first_name: 'Karim', rating: null }]
        : [row],
    );
    const service = new JoinRequestsService(
      {} as RidesService, {} as PricingService, { query } as unknown as DataSource,
      { get: (_key: string, fallback: unknown) => fallback } as unknown as ConfigService,
      {} as never, {} as never, {} as never,
    );

    const [request] = await service.findMyJoinRequests(rider);

    expect(request).toMatchObject({
      rider_first_name: 'Nusrat', rider_rating: 4.5, driver_first_name: 'Karim', driver_rating: null,
    });
    expect(query).toHaveBeenLastCalledWith(expect.not.stringContaining('phone'), [[12, 20]]);
  });
});

describe('JoinRequestsService.createJoinRequest for a route offer', () => {
  it.each(['COMPLETED', 'CANCELLED'])('refuses an offer whose ride is %s', async (status) => {
    const { service, findLiveSeat } = setup(status);

    await expect(service.createJoinRequest(rider, ask)).rejects.toThrow(
      new ConflictException('This route offer is closed'),
    );
    expect(findLiveSeat).not.toHaveBeenCalled();
  });

  it.each([null, 'ACCEPTED', 'IN_PROGRESS'])('takes an offer whose ride is %s', async (status) => {
    const { service, findLiveSeat } = setup(status);

    await expect(service.createJoinRequest(rider, ask)).rejects.toThrow('You already have an active ride (ride 77)');
    expect(findLiveSeat).toHaveBeenCalledWith(12);
  });
});
