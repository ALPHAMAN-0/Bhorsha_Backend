import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { DriversService } from '../fleet/drivers.service.js';
import { DriverAvailability } from '../fleet/entities/driver-profile.entity.js';
import type { VehiclesService } from '../fleet/vehicles.service.js';
import type { LedgerService } from '../ledger/ledger.service.js';
import { CancellationPolicy } from './cancellation-policy.js';
import { DriverRidesService } from './driver-rides.service.js';
import type { SeatRefundService } from './seat-refund.service.js';
import type { TripReceiptService } from './trip-receipt.service.js';

/** accept() with a fake database: ride 8 waits, with one seat whose pickup is at 23.78, 90.40. */
function setup(profile: { lastLat: number | null; lastLng: number | null }) {
  const query = vi.fn((sql: string, _params?: unknown[]) => {
    if (sql.includes('FROM rides') && sql.includes('FOR UPDATE')) {
      return [{ id: 8, status: 'REQUESTED', vehicleType: 'CAR', driverId: null, version: 1 }];
    }
    if (sql.includes('FROM vehicles')) {
      return [{ id: 5 }];
    }
    if (sql.includes("SET status = 'ACCEPTED'")) {
      return { records: [{ rideId: 8, status: 'ACCEPTED' }] };
    }
    if (sql.includes('FROM ride_passengers WHERE ride_id')) {
      return [{ id: 31, pickupLat: '23.780000', pickupLng: '90.400000' }];
    }
    return [];
  });
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const service = new DriverRidesService(
    { findMe: vi.fn().mockResolvedValue({ status: DriverAvailability.ONLINE, ...profile }) } as unknown as DriversService,
    {} as VehiclesService,
    { createQueryRunner: () => runner } as unknown as DataSource,
    {} as TripReceiptService,
    {} as LedgerService,
    {} as SeatRefundService,
    new CancellationPolicy({ get: (key: string) => (key === 'PICKUP_ETA_SPEED_KMH' ? '36' : undefined) } as unknown as ConfigService),
    { rideChanged: vi.fn() } as never,
    { enabled: false, closeRun: vi.fn().mockResolvedValue([]), notifyWithdrawn: vi.fn() } as never, // dispatch off: the pull model
  );
  const etaUpdates = () =>
    query.mock.calls.filter(([sql]) => sql.includes('SET accepted_eta_seconds')).map(([, params]) => params);
  return { service, etaUpdates };
}

describe('DriverRidesService.accept stores the pickup ETA (S13)', () => {
  it("stores the straight-line ETA from the driver's last location on each waiting seat", async () => {
    // 0.01 degrees of latitude is about 1.11 km: at 36 km/h (10 m/s) that is 112 s.
    const { service, etaUpdates } = setup({ lastLat: 23.79, lastLng: 90.4 });

    await service.accept(20, 8);

    const [[seatId, eta]] = etaUpdates() as [[number, number]];
    expect(seatId).toBe(31);
    expect(eta).toBeGreaterThan(105);
    expect(eta).toBeLessThan(120);
  });

  it('stores no ETA when the driver has sent no location: the ETA rule then does not apply', async () => {
    const { service, etaUpdates } = setup({ lastLat: null, lastLng: null });

    await expect(service.accept(20, 8)).resolves.toMatchObject({ rideId: 8, status: 'ACCEPTED' });

    expect(etaUpdates()).toEqual([]);
  });
});
