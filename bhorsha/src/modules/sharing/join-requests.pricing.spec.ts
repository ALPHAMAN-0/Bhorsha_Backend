import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { PricingService } from '../pricing/pricing.service.js';
import type { RidesService } from '../trips/rides.service.js';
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

function setup(currentBps: number) {
  const query = vi.fn((sql: string) => {
    if (sql.includes('FROM join_requests WHERE id')) {
      return { records: [request] };
    }
    if (sql.includes('UPDATE join_requests')) {
      return { records: [{ ...request, status: 'ACCEPTED' }] };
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
  const service = new JoinRequestsService(
    ridesService as unknown as RidesService,
    { commissionBps: currentBps } as unknown as PricingService,
    { createQueryRunner: () => runner } as unknown as DataSource,
    { get: (_key: string, fallback: unknown) => fallback } as unknown as ConfigService,
    { assertOffered: vi.fn() } as never,
  );
  return { service, ridesService };
}

describe('JoinRequestsService.respondJoinRequest: the commission rate is locked when the seat is joined (S3)', () => {
  it('writes the rate in force at joining into the seat snapshot, keeping the quote details', async () => {
    const { service, ridesService } = setup(1200);

    await service.respondJoinRequest(5, driver, true);

    const seat = ridesService.insertSeat.mock.calls[0][1];
    expect(seat.pricingSnapshot).toEqual({ fareRuleId: 4, predictedMinutes: 9, commissionBps: 1200 });
    expect(seat.farePaisa).toBe(12_000);
    expect(seat.joinRequestId).toBe(5);
  });

  it('does not change the quoted request snapshot object', async () => {
    const { service } = setup(900);
    await service.respondJoinRequest(5, driver, true);
    expect(request.pricing_snapshot.commissionBps).toBe(1500);
  });
});
