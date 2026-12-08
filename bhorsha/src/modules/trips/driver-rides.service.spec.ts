import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { DriversService } from '../fleet/drivers.service.js';
import { DriverAvailability } from '../fleet/entities/driver-profile.entity.js';
import type { VehiclesService } from '../fleet/vehicles.service.js';
import type { LedgerService } from '../ledger/ledger.service.js';
import { DriverRidesService } from './driver-rides.service.js';
import { CancellationPolicy } from './cancellation-policy.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import type { SeatRefundService } from './seat-refund.service.js';
import type { TripReceiptService } from './trip-receipt.service.js';

interface Scene {
  rideStatus?: string;
  rideDriverId?: number;
  passengerStatus?: string;
  hasArrived?: boolean;
  waitLeftSeconds?: number | null;
  othersLive?: number;
}

/** A fake database: answers each query of noShow() by what the SQL does. */
function setup(scene: Scene = {}) {
  const {
    rideStatus = 'ARRIVED',
    rideDriverId = 20,
    passengerStatus = 'CONFIRMED',
    hasArrived = true,
    waitLeftSeconds = 0,
    othersLive = 0,
  } = scene;
  const noShowAt = new Date('2026-12-05T06:10:00Z');
  const records = (rows: object[]) => ({ records: rows });

  const query = vi.fn((sql: string) => {
    if (sql.includes('FROM rides') && sql.includes('FOR UPDATE')) {
      return [
        { id: 8, status: rideStatus, driverId: rideDriverId, version: 3 },
      ];
    }
    if (sql.includes('"waitLeftSeconds"')) {
      return [
        {
          id: 31,
          status: passengerStatus,
          seats: 1,
          hasArrived,
          waitLeftSeconds,
        },
      ];
    }
    if (sql.includes("SET status = 'NO_SHOW'")) {
      return records([
        { passengerId: 31, passengerStatus: 'NO_SHOW', noShowAt },
      ]);
    }
    if (sql.includes('SET seats_free')) {
      return records([{ seatsFree: 2 }]);
    }
    if (sql.includes('count(*)')) {
      return [{ live: othersLive }];
    }
    return records([]);
  });
  const rideChanged = vi.fn();
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const service = new DriverRidesService(
    { findMe: vi.fn().mockResolvedValue({}) } as unknown as DriversService,
    {} as VehiclesService,
    { createQueryRunner: () => runner } as unknown as DataSource,
    {} as TripReceiptService,
    {} as LedgerService,
    { refundSoon: vi.fn() } as unknown as SeatRefundService,
    new CancellationPolicy({ get: () => undefined } as unknown as ConfigService),
    { rideChanged } as unknown as RealtimeService,
    { enabled: false, closeRun: vi.fn().mockResolvedValue([]), notifyWithdrawn: vi.fn() } as never, // dispatch off: the pull model
  );
  const ran = (part: string) =>
    query.mock.calls.some(([sql]) => sql.includes(part));
  return { service, runner, ran, noShowAt, rideChanged };
}

describe('DriverRidesService.noShow', () => {
  it('closes the seat as NO_SHOW and cancels a ride with nobody left', async () => {
    const { service, runner, ran, noShowAt } = setup();

    const result = await service.noShow(20, 8, 31);

    expect(result).toEqual({
      rideId: 8,
      rideStatus: 'CANCELLED',
      seatsFree: 2,
      passengerId: 31,
      passengerStatus: 'NO_SHOW',
      noShowAt,
    });
    expect(ran("cancel_reason = 'RIDER_CANCELLED'")).toBe(true);
    expect(runner.commitTransaction).toHaveBeenCalledOnce();
  });

  it('tells the ride room after the commit, and says nothing when it fails', async () => {
    const { service, rideChanged } = setup();
    await service.noShow(20, 8, 31);
    expect(rideChanged).toHaveBeenCalledExactlyOnceWith(8);

    const early = setup({ waitLeftSeconds: 125 });
    await expect(early.service.noShow(20, 8, 31)).rejects.toThrow(ConflictException);
    expect(early.rideChanged).not.toHaveBeenCalled();
  });

  it('keeps a shared ride going when other riders are still on it', async () => {
    const { service, ran } = setup({ othersLive: 1 });

    const result = await service.noShow(20, 8, 31);

    expect(result).toMatchObject({ rideStatus: 'ARRIVED', seatsFree: 2 });
    expect(ran("status = 'CANCELLED'")).toBe(false);
    expect(ran("status = 'COMPLETED'")).toBe(false);
  });

  it('completes a ride whose other riders were already dropped off', async () => {
    const { service, ran } = setup({ rideStatus: 'IN_PROGRESS' });

    const result = await service.noShow(20, 8, 31);

    expect(result.rideStatus).toBe('COMPLETED');
    expect(ran("status = 'COMPLETED'")).toBe(true);
  });

  it('refuses before the driver has waited 5 minutes', async () => {
    const { service, runner, ran } = setup({ waitLeftSeconds: 125 });

    await expect(service.noShow(20, 8, 31)).rejects.toThrow(
      new ConflictException('Wait 125 more seconds before marking a no-show'),
    );
    expect(ran("SET status = 'NO_SHOW'")).toBe(false);
    expect(runner.rollbackTransaction).toHaveBeenCalledOnce();
  });

  it('refuses before the driver has arrived', async () => {
    const { service } = setup({ hasArrived: false, waitLeftSeconds: null });

    await expect(service.noShow(20, 8, 31)).rejects.toThrow(
      'Arrive at the pickup first',
    );
  });

  it('refuses a rider who is already on board or closed', async () => {
    const { service } = setup({ passengerStatus: 'PICKED_UP' });

    await expect(service.noShow(20, 8, 31)).rejects.toThrow(
      'This passenger is not waiting for a pickup',
    );
  });

  it("refuses another driver's ride", async () => {
    const { service } = setup({ rideDriverId: 99 });

    await expect(service.noShow(20, 8, 31)).rejects.toThrow(ForbiddenException);
  });
});

describe('DriverRidesService.accept', () => {
  /** A fake database for accept(): ride 8 waits for a driver; the UPDATE answers with `updated`. */
  function acceptSetup(updated: object[]) {
    const rideChanged = vi.fn();
    const query = vi.fn((sql: string, _params?: unknown[]) => {
      if (sql.includes('FROM rides') && sql.includes('FOR UPDATE')) {
        return [{ id: 8, status: 'REQUESTED', vehicleType: 'CAR', driverId: null, version: 1 }];
      }
      if (sql.includes('FROM vehicles')) {
        return [{ id: 5 }];
      }
      return { records: sql.includes("SET status = 'ACCEPTED'") ? updated : [] };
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
      { findMe: vi.fn().mockResolvedValue({ status: DriverAvailability.ONLINE }) } as unknown as DriversService,
      {} as VehiclesService,
      { createQueryRunner: () => runner } as unknown as DataSource,
      {} as TripReceiptService,
      {} as LedgerService,
      {} as SeatRefundService,
      new CancellationPolicy({ get: () => undefined } as unknown as ConfigService),
      { rideChanged } as unknown as RealtimeService,
      { enabled: false, closeRun: vi.fn().mockResolvedValue([]), notifyWithdrawn: vi.fn() } as never, // dispatch off: the pull model
    );
    return { service, query, rideChanged };
  }

  it('accepts a request only while it is inside the 10-minute open window', async () => {
    const accepted = { rideId: 8, status: 'ACCEPTED', driverId: 20, vehicleId: 5, version: 2 };
    const { service, query } = acceptSetup([accepted]);

    await expect(service.accept(20, 8)).resolves.toEqual(accepted);

    const [sql, params] = query.mock.calls.find(([text]) => text.includes("SET status = 'ACCEPTED'"))!;
    expect(sql).toContain('created_at > now() - $5::interval');
    expect(params?.[4]).toBe('10 minutes');
  });

  it('tells the ride room after the commit, but not when the accept is refused', async () => {
    const accepted = { rideId: 8, status: 'ACCEPTED', driverId: 20, vehicleId: 5, version: 2 };
    const ok = acceptSetup([accepted]);
    await ok.service.accept(20, 8);
    expect(ok.rideChanged).toHaveBeenCalledExactlyOnceWith(8);

    const refused = acceptSetup([]);
    await expect(refused.service.accept(20, 8)).rejects.toThrow();
    expect(refused.rideChanged).not.toHaveBeenCalled();
  });

  it('answers 409 for a request that is too old or already taken', async () => {
    const { service } = acceptSetup([]);

    await expect(service.accept(20, 8)).rejects.toThrow('Ride is no longer available');
  });
});
