import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { PaymentsService } from '../ledger/payments.service.js';
import type { PricingService } from '../pricing/pricing.service.js';
import { RidesService } from './rides.service.js';
import type { SeatRefundService } from './seat-refund.service.js';

const rider: AuthUser = { id: 3, role: Role.RIDER, suspendedUntil: null };

const booking = {
  origin_lat: 23.75,
  origin_lng: 90.39,
  dest_lat: 23.8,
  dest_lng: 90.42,
  distance_km: 6.5,
};

/** A fake database and pricing for createRide(): every insert answers with ride 8. */
function setup(dispatchOn = false) {
  const price = {
    farePaisa: 19_500,
    ceilingPaisa: 30_000,
    snapshot: { fareRuleId: 4, predictedMinutes: 17, surgeMultiplier: 1.25, commissionBps: 1200 },
  };
  const pricingService = { priceTrip: vi.fn().mockResolvedValue(price) };
  const query = vi.fn((sql: string, _params?: unknown[]) => {
    if (sql.includes('INSERT INTO rides')) {
      return { records: [{ id: 8 }] };
    }
    return { records: [{ id: 31 }] };
  });
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const dispatch = {
    enabled: dispatchOn, // off: the pull model
    startRun: vi.fn().mockResolvedValue(1),
    advanceSoon: vi.fn().mockResolvedValue(undefined),
    closeRun: vi.fn().mockResolvedValue([]),
    notifyWithdrawn: vi.fn(),
  };
  const rideChanged = vi.fn();
  const service = new RidesService(
    pricingService as unknown as PricingService,
    { createQueryRunner: () => runner } as unknown as DataSource,
    {} as PaymentsService,
    {} as SeatRefundService,
    {} as never,
    {} as never,
    { rideChanged } as never,
    { assertOffered: vi.fn(), availability: vi.fn() } as never,
    dispatch as never,
    { enabled: false } as never, // women-only sharing (R16): off
  );
  const internals = service as unknown as Record<string, unknown>;
  internals.releaseWaitingBooking = vi.fn();
  internals.loadRide = vi.fn().mockResolvedValue({ id: 8 });
  return { service, pricingService, query, dispatch, rideChanged, runner };
}

describe('RidesService.createRide: the locked price (S3, S11)', () => {
  it('prices from the pickup and stores the whole pricing snapshot, commission rate included', async () => {
    const { service, pricingService, query } = setup();

    await service.createRide(rider, { ...booking, destination: 'Gulshan', origin: 'Dhanmondi' } as never);

    expect(pricingService.priceTrip).toHaveBeenCalledWith(
      'CAR',
      expect.any(Number),
      false,
      { pickup: { lat: 23.75, lng: 90.39 } },
    );
    const seatInsert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO ride_passengers'))!;
    const stored = JSON.parse(seatInsert[1]!.find((p: unknown) => typeof p === 'string' && p.startsWith('{')) as string);
    expect(stored).toMatchObject({
      fareRuleId: 4,
      predictedMinutes: 17,
      surgeMultiplier: 1.25,
      commissionBps: 1200,
      originLabel: 'Dhanmondi',
      destinationLabel: 'Gulshan',
    });
    expect(seatInsert[1]).toContain(19_500);
  });
});

describe('RidesService.createRide: dispatch (S10)', () => {
  it('opens a dispatch run in the booking transaction, then offers the ride after the commit', async () => {
    const { service, dispatch } = setup(true);
    await service.createRide(rider, booking as never);
    expect(dispatch.startRun).toHaveBeenCalledWith(expect.anything(), 8);
    expect(dispatch.advanceSoon).toHaveBeenCalledWith(8);
    expect(dispatch.startRun.mock.invocationCallOrder[0]).toBeLessThan(dispatch.advanceSoon.mock.invocationCallOrder[0]);
  });

  it('starts nothing with dispatch off: drivers pull the open rides', async () => {
    const { service, dispatch } = setup(false);
    await service.createRide(rider, booking as never);
    expect(dispatch.startRun).not.toHaveBeenCalled();
    expect(dispatch.advanceSoon).not.toHaveBeenCalled();
  });
});

describe('RidesService.createRide: realtime hint', () => {
  it('tells the realtime layer about the new ride after the commit', async () => {
    const { service, rideChanged, runner } = setup();

    await service.createRide(rider, booking as never);

    expect(rideChanged).toHaveBeenCalledWith(8);
    expect(runner.commitTransaction.mock.invocationCallOrder[0]).toBeLessThan(rideChanged.mock.invocationCallOrder[0]);
  });
});
