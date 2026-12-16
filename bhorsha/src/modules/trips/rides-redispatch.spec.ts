import { ConflictException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { PricingService } from '../pricing/pricing.service.js';
import { RidesService } from './rides.service.js';

const rider: AuthUser = { id: 12, role: Role.RIDER, suspendedUntil: null };
const driver: AuthUser = { id: 20, role: Role.DRIVER, suspendedUntil: null };

interface Scene {
  dispatchOn?: boolean;
  rideStatus?: string;
  seats?: { id: number; rider_id: number; join_request_id: number | null; status?: string }[];
}

/** A fake database and dispatch for the S10 parts of createRide() and cancelRide(). */
function setup(scene: Scene = {}) {
  const { dispatchOn = true, rideStatus = 'ACCEPTED', seats = [{ id: 41, rider_id: 12, join_request_id: null }] } = scene;
  const ride = {
    id: 8, status: rideStatus, driver_id: 20, vehicle_type: 'CAR', is_shared: false, seats_total: 3, seats_free: 0,
    accepted_at: new Date(),
  };
  const records = (rows: object[]) => ({ records: rows });
  const query = vi.fn((sql: string, _params?: unknown[]) => {
    if (sql.includes('UPDATE ride_passengers SET status')) {
      return records([{ id: seats[0].id }]);
    }
    if (sql.includes("UPDATE rides SET status = 'CANCELLED'")) {
      ride.status = 'CANCELLED';
      return records([{ id: ride.id }]);
    }
    if (sql.includes("SET status = 'REQUESTED'")) {
      ride.status = 'REQUESTED';
      ride.driver_id = null as never;
      return records([]);
    }
    if (sql.includes('FROM rides WHERE id = $1')) {
      return records([{ ...ride }]);
    }
    if (sql.includes('FROM ride_passengers WHERE ride_id = $1') || sql.includes('FROM ride_passengers p')) {
      return records(
        seats.map((s) => ({ pickup_lat: '23.78', pickup_lng: '90.4', ride_id: 8, seats: 1, status: 'CONFIRMED', ...s })),
      );
    }
    return records([]);
  });
  const runner = {
    connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(), release: vi.fn(),
    query,
  };
  const dispatch = {
    enabled: dispatchOn,
    startRun: vi.fn().mockResolvedValue(2),
    closeRun: vi.fn().mockResolvedValue([{ offerId: 1, driverId: 30, rideId: 8, reason: 'CANCELLED' }]),
    notifyWithdrawn: vi.fn(),
    advanceSoon: vi.fn().mockResolvedValue(undefined),
  };
  const service = new RidesService(
    {} as PricingService,
    { createQueryRunner: () => runner, query: vi.fn() } as unknown as DataSource,
    {} as never,
    { refundSoon: vi.fn() } as never,
    { postCancellationFee: vi.fn().mockResolvedValue({ fromHeldPaisa: 0 }) } as never,
    { assess: vi.fn().mockResolvedValue({ feePaisa: 0, waivedReason: 'NO_DRIVER_YET', freeUntil: null, etaGrowthSeconds: null }) } as never,
    { rideChanged: vi.fn() } as never,
    { assertOffered: vi.fn(), availability: vi.fn() } as never,
    dispatch as never,
    { enabled: false } as never, // women-only sharing (R16): off
  );
  const ran = (part: string) => query.mock.calls.some(([sql]) => sql.includes(part));
  return { service, dispatch, ran, query, runner };
}

describe('RidesService.cancelRide by the driver: re-dispatch (S10, README §11)', () => {
  it('puts the ride back to REQUESTED and starts a priority run instead of cancelling it', async () => {
    const { service, dispatch, ran } = setup();
    const result = await service.cancelRide(driver, 8);

    expect(ran("SET status = 'REQUESTED'")).toBe(true);
    expect(ran('SET arrived_at = NULL')).toBe(true);
    expect(ran("SET status = 'CANCELLED'")).toBe(false); // the rider's seat stays
    expect(ran("UPDATE rides SET status = 'CANCELLED'")).toBe(false);
    expect(dispatch.startRun).toHaveBeenCalledWith(expect.anything(), 8, { priority: true });
    expect(result.status).toBe('REQUESTED');
    expect(result.cancellation).toMatchObject({ fee_charged: false, reason: 'DRIVER_CANCELLED' });
  });

  it('expires the pending join requests and invites of the ride in the same transaction', async () => {
    const { service, query, runner } = setup();
    await service.cancelRide(driver, 8);

    const call = query.mock.calls.find(([sql]) => String(sql).includes('UPDATE join_requests'))!;
    expect(call[0]).toContain("SET status = 'EXPIRED'");
    expect(call[0]).toContain("status = 'PENDING'");
    expect(call[1]).toEqual([8]);
    expect(query.mock.invocationCallOrder[query.mock.calls.indexOf(call)]).toBeLessThan(
      runner.commitTransaction.mock.invocationCallOrder[0],
    );
  });

  it('leaves join requests alone when the ride is cancelled instead', async () => {
    const { service, query } = setup({ dispatchOn: false });
    await service.cancelRide(driver, 8);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('UPDATE join_requests'))).toBe(false);
  });

  it('offers it at once, after the commit', async () => {
    const { service, dispatch } = setup();
    await service.cancelRide(driver, 8);
    expect(dispatch.advanceSoon).toHaveBeenCalledWith(8);
  });

  it('records the driver on the ride, so they are never offered it again', async () => {
    const { service } = setup();
    const query = (service as unknown as { dataSource: { createQueryRunner: () => { query: ReturnType<typeof vi.fn> } } })
      .dataSource.createQueryRunner().query;
    await service.cancelRide(driver, 8);
    const reset = query.mock.calls.find(([sql]) => String(sql).includes("SET status = 'REQUESTED'"));
    expect(reset?.[1]).toEqual([8, 20]);
  });

  it('re-dispatches a driver who already arrived', async () => {
    const { service, dispatch } = setup({ rideStatus: 'ARRIVED' });
    await service.cancelRide(driver, 8);
    expect(dispatch.startRun).toHaveBeenCalled();
  });

  it('cancels as before with dispatch off (the pull model)', async () => {
    const { service, dispatch, ran } = setup({ dispatchOn: false });
    const result = await service.cancelRide(driver, 8);
    expect(result.status).toBe('CANCELLED');
    expect(ran("SET status = 'REQUESTED'")).toBe(false);
    expect(dispatch.startRun).not.toHaveBeenCalled();
    expect(dispatch.advanceSoon).not.toHaveBeenCalled();
  });

  it('cancels when a co-rider joined: the search carries the booking rider only', async () => {
    const { service, dispatch, ran } = setup({
      seats: [{ id: 41, rider_id: 12, join_request_id: null }, { id: 42, rider_id: 13, join_request_id: 5 }],
    });
    const result = await service.cancelRide(driver, 8);
    expect(result.status).toBe('CANCELLED');
    expect(ran("SET status = 'REQUESTED'")).toBe(false);
    expect(dispatch.startRun).not.toHaveBeenCalled();
  });

  it('cancels a ride the driver offered as a route: it has no booking to search for', async () => {
    const { service, dispatch } = setup({ seats: [{ id: 41, rider_id: 12, join_request_id: 9 }] });
    const result = await service.cancelRide(driver, 8);
    expect(result.status).toBe('CANCELLED');
    expect(dispatch.startRun).not.toHaveBeenCalled();
  });

  it('refuses to cancel with someone on board, as before', async () => {
    const { service } = setup({ rideStatus: 'IN_PROGRESS', seats: [{ id: 41, rider_id: 12, join_request_id: null, status: 'PICKED_UP' }] });
    await expect(service.cancelRide(driver, 8)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('RidesService.cancelRide by the rider while dispatch searches', () => {
  it('withdraws the open offers and tells the drivers after the commit', async () => {
    const { service, dispatch } = setup({ rideStatus: 'REQUESTED' });
    (service as unknown as { cancelOwnSeat: unknown }).cancelOwnSeat = vi.fn().mockResolvedValue({ id: 41, rider_id: 12 });
    (service as unknown as { chargeCancellationFee: unknown }).chargeCancellationFee = vi.fn().mockResolvedValue({ fee_charged: false });
    await service.cancelRide(rider, 8);
    expect(dispatch.closeRun).toHaveBeenCalledWith(expect.anything(), 8);
    expect(dispatch.notifyWithdrawn).toHaveBeenCalledWith([{ offerId: 1, driverId: 30, rideId: 8, reason: 'CANCELLED' }]);
  });
});
