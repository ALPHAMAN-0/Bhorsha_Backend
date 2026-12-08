import type { DataSource } from 'typeorm';
import type { DriversService } from '../fleet/drivers.service.js';
import type { VehiclesService } from '../fleet/vehicles.service.js';
import { TransferKind } from '../ledger/accounts.js';
import type { LedgerService } from '../ledger/ledger.service.js';
import { DriverRidesService } from './driver-rides.service.js';
import type { SeatRefundService } from './seat-refund.service.js';
import type { TripReceiptService } from './trip-receipt.service.js';

const PICKED_UP_AT = new Date('2026-12-05T06:00:00Z');
const minutesLater = (minutes: number) => new Date(PICKED_UP_AT.getTime() + minutes * 60_000);

/** The pricing snapshot of a 20 minute, Tk 1 a minute trip booked at 10% commission. */
const SNAPSHOT = { predictedMinutes: 20, perMinPaisa: 100, commissionBps: 1000 };

interface Scene {
  snapshot?: Record<string, unknown> | null;
  tripMinutes?: number;
  farePaisa?: string;
  /** What ledger.post answers: false when the business key was posted before. */
  created?: boolean;
  /** COMMISSION_BPS now (what an older booking without a locked rate would fall back to). */
  envBps?: number;
}

/** A fake database and ledger for dropoff(): the ride is in progress and the passenger on board. */
function setup(scene: Scene = {}) {
  const { snapshot = SNAPSHOT, tripMinutes = 20, farePaisa = '40000', created = true, envBps = 1500 } = scene;
  const query = vi.fn((sql: string) => {
    if (sql.includes('FROM rides') && sql.includes('FOR UPDATE')) {
      return [{ id: 8, status: 'IN_PROGRESS', driverId: 20, version: 3 }];
    }
    if (sql.includes('FROM ride_passengers') && sql.includes('FOR NO KEY UPDATE')) {
      return [{ id: 31, status: 'PICKED_UP' }];
    }
    if (sql.includes("SET status = 'DROPPED'")) {
      return {
        records: [
          {
            passengerId: 31,
            passengerStatus: 'DROPPED',
            seats: 1,
            riderId: 3,
            farePaisa,
            pricingSnapshot: snapshot,
            pickedUpAt: PICKED_UP_AT,
            droppedAt: minutesLater(tripMinutes),
          },
        ],
      };
    }
    if (sql.includes('count(*)')) {
      return [{ live: 0 }];
    }
    return { records: [{ rideStatus: 'COMPLETED', seatsFree: 0 }] };
  });
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const settlement = {
    method: 'CASH',
    farePaisa: Number(farePaisa),
    commissionPaisa: 0,
    paidByBkashPaisa: 0,
    creditUsedPaisa: 0,
    feesCollectedPaisa: 0,
    cashToCollectPaisa: Number(farePaisa),
    overpaidPaisa: 0,
  };
  const ledger = {
    defaultCommissionBps: envBps,
    settleFare: vi.fn().mockResolvedValue(settlement),
    post: vi.fn().mockResolvedValue({ transferId: '1', created }),
  };
  const service = new DriverRidesService(
    { findMe: vi.fn().mockResolvedValue({}) } as unknown as DriversService,
    {} as VehiclesService,
    { createQueryRunner: () => runner } as unknown as DataSource,
    { send: vi.fn() } as unknown as TripReceiptService,
    ledger as unknown as LedgerService,
    { refundSoon: vi.fn() } as unknown as SeatRefundService,
    {} as never,
    { rideChanged: vi.fn() } as never,
    { enabled: false, closeRun: vi.fn().mockResolvedValue([]), notifyWithdrawn: vi.fn() } as never, // dispatch off: the pull model
  );
  return { service, ledger, runner };
}

describe('DriverRidesService.dropoff: commission lock (S3)', () => {
  it('settles at the rate locked in the snapshot, not the current COMMISSION_BPS', async () => {
    const { service, ledger } = setup({ envBps: 2500 });

    await service.dropoff(20, 8, 31);

    expect(ledger.settleFare).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ commissionBps: 1000, passengerId: 31, farePaisa: 40_000 }),
    );
  });

  it('keeps each booking at its own locked rate when the setting changes', async () => {
    const old = setup({ snapshot: { ...SNAPSHOT, commissionBps: 1500 }, envBps: 500 });
    const recent = setup({ snapshot: { ...SNAPSHOT, commissionBps: 800 }, envBps: 500 });

    await old.service.dropoff(20, 8, 31);
    await recent.service.dropoff(20, 8, 31);

    expect(old.ledger.settleFare.mock.calls[0][1].commissionBps).toBe(1500);
    expect(recent.ledger.settleFare.mock.calls[0][1].commissionBps).toBe(800);
  });

  it('falls back to the current rate only for a seat booked before the rate was stored', async () => {
    const { service, ledger } = setup({ snapshot: { predictedMinutes: 20, perMinPaisa: 100 }, envBps: 1200 });
    await service.dropoff(20, 8, 31);
    expect(ledger.settleFare.mock.calls[0][1].commissionBps).toBe(1200);
  });
});

describe('DriverRidesService.dropoff: jam protection (FR-PR-5)', () => {
  it.each([5, 20, 30])('pays nothing when the trip took %s min of a predicted 20 (up to 1.5x)', async (tripMinutes) => {
    const { service, ledger } = setup({ tripMinutes });

    const result = await service.dropoff(20, 8, 31);

    expect(ledger.post).not.toHaveBeenCalled();
    expect(result.jamProtectionTk).toBe(0);
  });

  it('pays per_min x the minutes beyond 1.5x, from JAM_PROTECTION to the driver', async () => {
    // fare Tk 400, commission 10% = Tk 40, cap Tk 20. 38 min: 8 min beyond 30 x Tk 1 = Tk 8.
    const { service, ledger } = setup({ tripMinutes: 38 });

    const result = await service.dropoff(20, 8, 31);

    expect(ledger.post).toHaveBeenCalledTimes(1);
    const [, transfer] = ledger.post.mock.calls[0];
    expect(transfer).toMatchObject({
      kind: TransferKind.JAM_PROTECTION,
      businessKey: 'jam:31',
      ridePassengerId: 31,
    });
    expect(transfer.lines).toEqual([
      { account: { kind: 'JAM_PROTECTION', ownerUserId: null }, amountPaisa: 800 },
      { account: { kind: 'DRIVER_EARNINGS', ownerUserId: 20 }, amountPaisa: -800 },
    ]);
    expect(result.jamProtectionTk).toBe(8);
    expect(result.fareTk).toBe(400); // the rider's price never changes
  });

  it('caps the payment at 50% of the passenger commission', async () => {
    const { service, ledger } = setup({ tripMinutes: 300 });

    const result = await service.dropoff(20, 8, 31);

    expect(ledger.post.mock.calls[0][1].lines[0].amountPaisa).toBe(2000);
    expect(result.jamProtectionTk).toBe(20);
  });

  it('works out the cap from the locked commission rate, not the current one', async () => {
    const { service, ledger } = setup({ tripMinutes: 300, envBps: 5000 });
    await service.dropoff(20, 8, 31);
    expect(ledger.post.mock.calls[0][1].lines[0].amountPaisa).toBe(2000); // 10% of Tk 400, halved
  });

  it('posts in the same transaction as the drop-off', async () => {
    const { service, ledger, runner } = setup({ tripMinutes: 60 });
    await service.dropoff(20, 8, 31);
    expect(ledger.post).toHaveBeenCalledOnce();
    expect(runner.commitTransaction).toHaveBeenCalledOnce();
    expect(runner.rollbackTransaction).not.toHaveBeenCalled();
  });

  it('reports 0 when the ledger already holds this passenger\'s jam payment (a retry posts nothing twice)', async () => {
    const { service, ledger } = setup({ tripMinutes: 60, created: false });

    const result = await service.dropoff(20, 8, 31);

    expect(ledger.post.mock.calls[0][1].businessKey).toBe('jam:31');
    expect(result.jamProtectionTk).toBe(0);
  });

  it('pays nothing for a seat booked before predictions were stored', async () => {
    const { service, ledger } = setup({ snapshot: { commissionBps: 1000 }, tripMinutes: 500 });
    const result = await service.dropoff(20, 8, 31);
    expect(ledger.post).not.toHaveBeenCalled();
    expect(result.jamProtectionTk).toBe(0);
  });

  it('rolls the whole drop-off back when the jam posting fails', async () => {
    const { service, ledger, runner } = setup({ tripMinutes: 60 });
    ledger.post.mockRejectedValue(new Error('ledger down'));

    await expect(service.dropoff(20, 8, 31)).rejects.toThrow('ledger down');

    expect(runner.rollbackTransaction).toHaveBeenCalledOnce();
    expect(runner.commitTransaction).not.toHaveBeenCalled();
  });
});
