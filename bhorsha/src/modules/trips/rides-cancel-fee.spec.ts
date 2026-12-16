import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import type { DriversService } from '../fleet/drivers.service.js';
import { Role } from '../identity/entities/user.entity.js';
import type { LedgerService } from '../ledger/ledger.service.js';
import type { PaymentsService } from '../ledger/payments.service.js';
import type { PricingService } from '../pricing/pricing.service.js';
import { CancellationFeeService } from './cancellation-fee.service.js';
import { CancellationPolicy } from './cancellation-policy.js';
import { RidesService } from './rides.service.js';
import type { SeatRefundService } from './seat-refund.service.js';

const NOW = new Date('2026-12-08T10:10:00Z');
const rider: AuthUser = { id: 12, role: Role.RIDER, suspendedUntil: null };
const otherRider: AuthUser = { id: 13, role: Role.RIDER, suspendedUntil: null };
const driver: AuthUser = { id: 20, role: Role.DRIVER, suspendedUntil: null };
const secondsAgo = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

// The pickup is at 23.78, 90.40. 0.01 degrees of latitude is about 1.11 km.
const PICKUP = { pickup_lat: '23.780000', pickup_lng: '90.400000' };

interface Scene {
  rideStatus?: string;
  driverId?: number | null;
  /** Seconds since the driver accepted; null: nobody has. */
  acceptedAgo?: number | null;
  isShared?: boolean;
  seats?: { id: number; rider_id: number; status?: string; createdAgo?: number; eta?: number | null }[];
  /** The driver's latest location. */
  driverAt?: { lastLat: number | null; lastLng: number | null; lastLocationAt?: Date | null };
  /** REALTIME_STALE_SECONDS in the config. */
  staleSeconds?: number;
  held?: { fromHeldPaisa: number; fromDuesPaisa: number };
}

/** A fake database and ledger for cancelRide() and cancelFeeQuote(). */
function setup(scene: Scene = {}) {
  const {
    rideStatus = 'ACCEPTED',
    driverId = 20,
    acceptedAgo = 600,
    isShared = false,
    seats = [{ id: 41, rider_id: 12 }],
    driverAt: driverPosition = { lastLat: 23.78, lastLng: 90.4 },
  } = scene;
  // A fresh position unless the scene says otherwise.
  const driverAt = { lastLocationAt: secondsAgo(5), ...driverPosition };
  const ride = {
    id: 8,
    status: rideStatus,
    driver_id: driverId,
    vehicle_type: 'CAR',
    is_shared: isShared,
    seats_total: 3,
    seats_free: 1,
    accepted_at: acceptedAgo === null ? null : secondsAgo(acceptedAgo),
  };
  const passengers = () =>
    seats.map((s) => ({
      ...PICKUP,
      ride_id: 8,
      seats: 1,
      status: 'CONFIRMED',
      accepted_eta_seconds: s.eta === undefined ? 60 : s.eta,
      ...s,
      created_at: secondsAgo(s.createdAgo ?? 900),
    }));
  const records = (rows: object[]) => ({ records: rows });
  const query = vi.fn((sql: string, _params?: unknown[]) => {
    if (sql.includes('UPDATE ride_passengers SET status')) {
      return records([{ id: seats[0].id }]);
    }
    if (sql.includes("UPDATE rides SET status = 'CANCELLED'")) {
      ride.status = 'CANCELLED';
      return records([{ id: ride.id }]);
    }
    if (sql.includes('FROM rides WHERE id = $1')) {
      return records([{ ...ride }]);
    }
    if (sql.includes('FROM ride_passengers WHERE ride_id = $1')) {
      return records(passengers());
    }
    return records([]);
  });
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const postCancellationFee = vi
    .fn()
    .mockResolvedValue({ created: true, ...(scene.held ?? { fromHeldPaisa: 0, fromDuesPaisa: 3000 }) });
  const refundSoon = vi.fn();
  const dataSource = {
    createQueryRunner: () => runner,
    // cancelFeeQuote reads straight from the data source.
    query: (sql: string, params: unknown[]) => query(sql, params).records,
  } as unknown as DataSource;
  const policy = new CancellationPolicy({ get: () => undefined } as unknown as ConfigService);
  const config = { get: (key: string) => (key === 'REALTIME_STALE_SECONDS' ? scene.staleSeconds : undefined) } as unknown as ConfigService;
  const service = new RidesService(
    {} as PricingService,
    dataSource,
    {} as PaymentsService,
    { refundSoon } as unknown as SeatRefundService,
    { postCancellationFee } as unknown as LedgerService,
    new CancellationFeeService(policy, { findMe: vi.fn().mockResolvedValue(driverAt) } as unknown as DriversService, config),
    { rideChanged: vi.fn() } as never,
    { assertOffered: vi.fn(), availability: vi.fn() } as never,
    { enabled: false, closeRun: vi.fn().mockResolvedValue([]), notifyWithdrawn: vi.fn() } as never, // dispatch off: the pull model
    { enabled: false } as never, // women-only sharing (R16): off
  );
  const ranWith = (part: string) =>
    query.mock.calls.find(([sql]) => sql.includes(part))?.[1] as unknown[] | undefined;
  return { service, query, runner, postCancellationFee, refundSoon, ranWith };
}

describe('RidesService.cancelRide: the cancellation fee (S13)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is free within 2 minutes of the driver accepting', async () => {
    const { service, postCancellationFee, ranWith } = setup({ acceptedAgo: 90 });

    const result = await service.cancelRide(rider, 8);

    expect(result.status).toBe('CANCELLED');
    expect(result.cancellation).toMatchObject({ fee_charged: false, fee_bdt: 0, reason: 'WITHIN_FREE_WINDOW' });
    expect(postCancellationFee).not.toHaveBeenCalled();
    expect(ranWith('SET cancel_fee_paisa')).toEqual([41, 0, 0, 'WITHIN_FREE_WINDOW', null]);
  });

  it('charges the fee to the driver once the 2 minutes are over, in the cancel transaction', async () => {
    const { service, postCancellationFee, runner, ranWith, refundSoon } = setup({ acceptedAgo: 121 });

    const result = await service.cancelRide(rider, 8);

    expect(postCancellationFee).toHaveBeenCalledWith(expect.anything(), {
      passengerId: 41,
      riderId: 12,
      driverId: 20,
      feePaisa: 3000,
    });
    expect(result.cancellation).toMatchObject({
      fee_charged: true,
      fee_bdt: 30,
      reason: 'FREE_WINDOW_ENDED',
      taken_from: 'DUES',
    });
    expect(ranWith('SET cancel_fee_paisa')).toEqual([41, 3000, 0, null, 20]);
    expect(runner.commitTransaction).toHaveBeenCalledOnce();
    expect(refundSoon).toHaveBeenCalledWith([41], 'CANCELLED');
  });

  it('is free when no driver has accepted yet, however long the rider waited', async () => {
    const { service, postCancellationFee } = setup({
      rideStatus: 'REQUESTED',
      driverId: null,
      acceptedAgo: null,
      seats: [{ id: 41, rider_id: 12, createdAgo: 3000, eta: null }],
    });

    const result = await service.cancelRide(rider, 8);

    expect(result.cancellation).toMatchObject({ fee_charged: false, reason: 'NO_DRIVER_YET', free_until: null });
    expect(postCancellationFee).not.toHaveBeenCalled();
  });

  it("is free when the driver's ETA grew by 5 minutes or more since they accepted", async () => {
    // About 2.2 km away at 20 km/h is about 400 s, against 60 s when they accepted.
    const { service, postCancellationFee } = setup({ driverAt: { lastLat: 23.8, lastLng: 90.4 } });

    const result = await service.cancelRide(rider, 8);

    expect(result.cancellation).toMatchObject({ fee_charged: false, reason: 'DRIVER_ETA_GREW' });
    expect(result.cancellation.eta_growth_seconds).toBeGreaterThanOrEqual(300);
    expect(postCancellationFee).not.toHaveBeenCalled();
  });

  it('still charges when the ETA grew by less than 5 minutes', async () => {
    // About 1.67 km away is about 300 s: 240 s more than the 60 s at accept.
    const { service, postCancellationFee } = setup({ driverAt: { lastLat: 23.795, lastLng: 90.4 } });

    const result = await service.cancelRide(rider, 8);

    expect(result.cancellation.fee_charged).toBe(true);
    expect(result.cancellation.eta_growth_seconds).toBeLessThan(300);
    expect(postCancellationFee).toHaveBeenCalledOnce();
  });

  it("ignores a stale driver position (older than 15 s): the ETA rule cannot be shown, so the fee applies", async () => {
    const { service, postCancellationFee } = setup({
      driverAt: { lastLat: 23.8, lastLng: 90.4, lastLocationAt: secondsAgo(16) },
    });

    const result = await service.cancelRide(rider, 8);

    expect(result.cancellation).toMatchObject({ fee_charged: true, eta_growth_seconds: null });
    expect(postCancellationFee).toHaveBeenCalledOnce();
  });

  it('still uses a position exactly at the limit, and treats a position with no time as unknown', async () => {
    const atLimit = setup({ driverAt: { lastLat: 23.8, lastLng: 90.4, lastLocationAt: secondsAgo(15) } });
    expect((await atLimit.service.cancelRide(rider, 8)).cancellation.reason).toBe('DRIVER_ETA_GREW');

    const noTime = setup({ driverAt: { lastLat: 23.8, lastLng: 90.4, lastLocationAt: null } });
    expect((await noTime.service.cancelRide(rider, 8)).cancellation.fee_charged).toBe(true);
  });

  it('reads the age limit from REALTIME_STALE_SECONDS', async () => {
    const { service } = setup({
      staleSeconds: 60,
      driverAt: { lastLat: 23.8, lastLng: 90.4, lastLocationAt: secondsAgo(40) },
    });

    expect((await service.cancelRide(rider, 8)).cancellation.reason).toBe('DRIVER_ETA_GREW');
  });

  it('charges when the driver sent no location: the ETA rule cannot be shown', async () => {
    const { service } = setup({ driverAt: { lastLat: null, lastLng: null } });

    const result = await service.cancelRide(rider, 8);

    expect(result.cancellation).toMatchObject({ fee_charged: true, eta_growth_seconds: null });
  });

  it('takes the fee from a bKash payment: the response says HELD, the rest is refunded after the commit', async () => {
    const { service, refundSoon, ranWith } = setup({ held: { fromHeldPaisa: 3000, fromDuesPaisa: 0 } });

    const result = await service.cancelRide(rider, 8);

    expect(result.cancellation).toMatchObject({ fee_charged: true, taken_from: 'HELD' });
    expect(ranWith('SET cancel_fee_paisa')).toEqual([41, 3000, 3000, null, 20]);
    expect(refundSoon).toHaveBeenCalledWith([41], 'CANCELLED');
  });

  it('says BOTH when the payment held less than the fee', async () => {
    const { service } = setup({ held: { fromHeldPaisa: 1000, fromDuesPaisa: 2000 } });

    const result = await service.cancelRide(rider, 8);

    expect(result.cancellation.taken_from).toBe('BOTH');
  });

  it("charges only the cancelling rider's seat on a shared ride, which keeps going", async () => {
    const { service, postCancellationFee, ranWith, query } = setup({
      isShared: true,
      seats: [
        { id: 41, rider_id: 12 },
        { id: 42, rider_id: 13 },
      ],
    });

    const result = await service.cancelRide(rider, 8);

    expect(postCancellationFee).toHaveBeenCalledOnce();
    expect(postCancellationFee).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ passengerId: 41, riderId: 12 }));
    expect(ranWith('SET cancel_fee_paisa')?.[0]).toBe(41);
    expect(query.mock.calls.some(([sql]) => sql.includes('seats_free = seats_free + $2'))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes("UPDATE rides SET status = 'CANCELLED'"))).toBe(false);
    expect(result.cancellation.fee_charged).toBe(true);
  });

  it('gives a rider who joined an accepted shared ride their own 2 minutes', async () => {
    const { service, postCancellationFee } = setup({
      isShared: true,
      acceptedAgo: 900,
      seats: [
        { id: 41, rider_id: 12 },
        { id: 42, rider_id: 13, createdAgo: 60, eta: null },
      ],
    });

    const result = await service.cancelRide(otherRider, 8);

    expect(result.cancellation).toMatchObject({ fee_charged: false, reason: 'WITHIN_FREE_WINDOW' });
    expect(postCancellationFee).not.toHaveBeenCalled();
  });

  it('refuses a fee for a seat already on board, and posts nothing', async () => {
    const { service, postCancellationFee, runner } = setup({ seats: [{ id: 41, rider_id: 12, status: 'PICKED_UP' }] });

    await expect(service.cancelRide(rider, 8)).rejects.toBeInstanceOf(ConflictException);

    expect(postCancellationFee).not.toHaveBeenCalled();
    expect(runner.rollbackTransaction).toHaveBeenCalledOnce();
  });

  it('rolls the cancel back when the fee cannot be posted', async () => {
    const { service, postCancellationFee, runner, refundSoon } = setup();
    postCancellationFee.mockRejectedValue(new Error('ledger down'));

    await expect(service.cancelRide(rider, 8)).rejects.toThrow('ledger down');

    expect(runner.rollbackTransaction).toHaveBeenCalledOnce();
    expect(runner.commitTransaction).not.toHaveBeenCalled();
    expect(refundSoon).not.toHaveBeenCalled();
  });
});

describe('RidesService.cancelRide by the driver after accepting (S13)', () => {
  it('charges the rider nothing, and records the cancellation as a driver metric', async () => {
    const { service, postCancellationFee, ranWith, refundSoon } = setup({ acceptedAgo: 3000 });

    const result = await service.cancelRide(driver, 8);

    expect(result).toMatchObject({ status: 'CANCELLED' });
    expect(result.cancellation).toMatchObject({ fee_charged: false, fee_bdt: 0, reason: 'DRIVER_CANCELLED' });
    expect(postCancellationFee).not.toHaveBeenCalled();
    expect(ranWith('SET cancelled_by_driver_id')).toEqual([8, 20]);
    expect(ranWith('SET cancel_fee_paisa')).toBeUndefined(); // no strike, no fee on the seat
    expect(refundSoon).toHaveBeenCalledWith([41], 'CANCELLED');
  });
});

describe('RidesService.cancelFeeQuote', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says what cancelling would cost, and changes nothing', async () => {
    const { service, query, postCancellationFee, runner } = setup({ acceptedAgo: 500 });

    const quote = await service.cancelFeeQuote(rider, 8);

    expect(quote).toMatchObject({ fee_charged: true, fee_bdt: 30, reason: 'FREE_WINDOW_ENDED' });
    expect(postCancellationFee).not.toHaveBeenCalled();
    expect(runner.startTransaction).not.toHaveBeenCalled();
    expect(query.mock.calls.every(([sql]) => !/^\s*UPDATE/.test(sql))).toBe(true);
  });

  it('says it is free, and until when, inside the free window', async () => {
    const { service } = setup({ acceptedAgo: 30 });

    const quote = await service.cancelFeeQuote(rider, 8);

    expect(quote).toMatchObject({ fee_charged: false, fee_bdt: 0, reason: 'WITHIN_FREE_WINDOW' });
    expect(quote.free_until).toEqual(secondsAgo(-90));
  });

  it('says it is free before any driver accepts', async () => {
    const { service } = setup({ rideStatus: 'REQUESTED', driverId: null, acceptedAgo: null });

    await expect(service.cancelFeeQuote(rider, 8)).resolves.toMatchObject({ reason: 'NO_DRIVER_YET' });
  });

  it('answers 404 for a ride the caller is not on, the same as for a missing ride (no existence leak)', async () => {
    const { service } = setup({ rideStatus: 'COMPLETED' });

    await expect(service.cancelFeeQuote({ ...rider, id: 99 }, 8)).rejects.toThrow(new NotFoundException('Ride 8 not found'));
  });

  it('refuses a closed ride, a seat already on board, and a missing ride', async () => {
    await expect(setup({ rideStatus: 'CANCELLED' }).service.cancelFeeQuote(rider, 8)).rejects.toThrow(
      new ConflictException('This ride is already cancelled'),
    );
    await expect(
      setup({ seats: [{ id: 41, rider_id: 12, status: 'PICKED_UP' }] }).service.cancelFeeQuote(rider, 8),
    ).rejects.toThrow('You are already on board');
    const missing = setup();
    missing.query.mockReturnValue({ records: [] });
    await expect(missing.service.cancelFeeQuote(rider, 404)).rejects.toBeInstanceOf(NotFoundException);
  });
});
