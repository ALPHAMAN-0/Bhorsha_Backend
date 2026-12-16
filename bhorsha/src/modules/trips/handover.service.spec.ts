import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { DispatchService } from '../dispatch/dispatch.service.js';
import type { DriversService } from '../fleet/drivers.service.js';
import type { LedgerService } from '../ledger/ledger.service.js';
import type { LocationService } from '../realtime/location.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import { HandoverService } from './handover.service.js';
import type { SeatRefundService } from './seat-refund.service.js';

const KM = 1 / 111.195;
const BROKE_AT = new Date('2026-12-16T08:20:00Z');

interface Fake {
  ride?: Partial<{ status: string; driverId: number; seatsTaken: number }> | null;
  onBoard?: number;
  candidates?: number[];
  vehicle?: boolean;
  moved?: boolean;
  seats?: Array<Record<string, unknown>>;
  due?: boolean;
}

function setup(fake: Fake = {}) {
  const sqls: string[] = [];
  const settled: Array<Record<string, unknown>> = [];
  const ride = fake.ride === null ? null : {
    id: 9, status: 'IN_PROGRESS', vehicleType: 'CAR', driverId: 4, vehicleId: 40, version: 3, seatsTaken: 1,
    acceptedAt: new Date('2026-12-16T08:00:00Z'), ...fake.ride,
  };
  const legs = [{
    leg_no: 1, driver_id: 4, vehicle_id: 40, started_at: new Date('2026-12-16T08:00:00Z'), broke_down_at: BROKE_AT,
    breakdown_lat: 23.8 + 2 * KM, breakdown_lng: 90.4, breakdown_note: null,
  }];
  const rowsFor = (sql: string): unknown[] => {
    sqls.push(sql);
    if (sql.startsWith('SELECT id, status, vehicle_type')) return ride ? [ride] : [];
    if (sql.startsWith('SELECT count(*)::int AS n FROM ride_passengers')) return [{ n: fake.onBoard ?? 1 }];
    if (sql.startsWith('UPDATE ride_legs')) return [{ leg_no: 1 }];
    if (sql.startsWith("UPDATE rides SET status = 'AWAITING_HANDOVER'")) return fake.moved === false ? [] : [{ id: 9 }];
    if (sql.startsWith('SELECT DISTINCT driver_id')) return (fake.candidates ?? []).map((driverId) => ({ driverId }));
    if (sql.startsWith('SELECT leg_no')) return legs;
    if (sql.startsWith('SELECT user_id FROM driver_profiles')) return [{ user_id: 7 }];
    if (sql.startsWith('SELECT id, seats FROM vehicles')) return fake.vehicle === false ? [] : [{ id: 70, seats: 2 }];
    if (sql.includes("SET status = 'IN_PROGRESS', driver_id")) return [{ id: 9 }];
    if (sql.startsWith('INSERT INTO ride_legs')) return [];
    if (sql.startsWith('SELECT r.id FROM rides r')) return fake.due === false ? [] : [{ id: 9 }];
    if (sql.startsWith('SELECT id, rider_id AS "riderId"')) return fake.seats ?? [];
    if (sql.startsWith('UPDATE ride_passengers') || sql.startsWith("UPDATE rides SET status = 'CANCELLED'")) return [];
    if (sql.startsWith('SELECT r.id AS ride_id, r.status')) {
      return [{ ride_id: 9, status: ride?.status ?? 'IN_PROGRESS', vehicle_type: 'CAR', driver_id: 4, cancel_reason: null, rider_ids: [30] }];
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
  };
  const query = vi.fn(async (sql: string, _params: unknown[] = [], structured?: boolean) => {
    const rows = rowsFor(sql.trim());
    return structured ? { records: rows } : rows;
  });
  const runner = { connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(), release: vi.fn(), query };
  const dataSource = { createQueryRunner: () => runner, query } as unknown as DataSource;
  const drivers = { findMe: vi.fn(async () => ({ status: 'ONLINE', user: { suspendedUntil: null } })) } as unknown as DriversService;
  const dispatch = {
    findCandidatesNear: vi.fn(async () => ({ candidates: (fake.candidates ?? []).map((driverId) => ({ driverId })), reservedInRange: 0 })),
  } as unknown as DispatchService;
  const ledger = {
    defaultCommissionBps: 1000,
    settleFare: vi.fn(async (_tx: unknown, fare: Record<string, unknown>) => {
      settled.push(fare);
      return { overpaidPaisa: 0 };
    }),
  } as unknown as LedgerService;
  const handoverToDriver = vi.fn();
  const realtime = { rideChanged: vi.fn(), handoverToDriver } as unknown as RealtimeService;
  const config = { get: () => 'false' } as unknown as ConfigService;
  const service = new HandoverService(
    dataSource, drivers, dispatch, ledger,
    { refundSoon: vi.fn() } as unknown as SeatRefundService, realtime,
    { stateOf: vi.fn() } as unknown as LocationService, config,
  );
  return { service, sqls, settled, realtime, dispatch, handoverToDriver };
}

describe('HandoverService.reportBreakdown', () => {
  const here = { lat: 23.8 + 2 * KM, lng: 90.4 };

  it('puts the ride on hold and tells the nearby drivers with room for it', async () => {
    const { service, sqls, handoverToDriver } = setup({ candidates: [7, 8] });
    const view = await service.reportBreakdown(4, 9, here);
    expect(sqls.some((s) => s.startsWith("UPDATE rides SET status = 'AWAITING_HANDOVER'"))).toBe(true);
    expect(view.drivers_told).toBe(2);
    expect(handoverToDriver).toHaveBeenCalledTimes(2);
  });

  it('records the one driver so far as leg 1 when the ride had no legs', async () => {
    const { service, sqls } = setup();
    await service.reportBreakdown(4, 9, here);
    expect(sqls.some((s) => s.startsWith('UPDATE ride_legs'))).toBe(true);
  });

  it.each([
    ['another driver’s ride', { ride: { driverId: 5 } }, 'belongs to another driver'],
    ['a ride not under way', { ride: { status: 'ARRIVED' } }, 'Only a ride in progress'],
    ['a ride with nobody on board', { onBoard: 0 }, 'Nobody is on board'],
    ['a ride that changed meanwhile', { moved: false }, 'changed meanwhile'],
    ['a missing ride', { ride: null }, 'Ride 9 not found'],
  ])('refuses %s', async (_case, fake, message) => {
    const { service } = setup(fake as Fake);
    await expect(service.reportBreakdown(4, 9, here)).rejects.toThrow(message);
  });
});

describe('HandoverService.takeOver', () => {
  it('moves the ride to the new driver and opens the next leg', async () => {
    const { service, sqls } = setup({ ride: { status: 'AWAITING_HANDOVER' }, candidates: [7] });
    await service.takeOver(7, 9);
    const lockAt = sqls.findIndex((s) => s.startsWith('SELECT id, status, vehicle_type'));
    const driverAt = sqls.findIndex((s) => s.startsWith('SELECT user_id FROM driver_profiles'));
    expect(lockAt).toBeLessThan(driverAt); // the ride first, then the driver
    expect(sqls.some((s) => s.startsWith('INSERT INTO ride_legs'))).toBe(true);
  });

  it.each([
    ['a ride not waiting', { ride: { status: 'IN_PROGRESS' }, candidates: [7] }, 7, 'not waiting for a handover'],
    ['the driver who broke down', { ride: { status: 'AWAITING_HANDOVER' }, candidates: [4] }, 4, 'You reported this breakdown'],
    ['a driver dispatch would not offer it to', { ride: { status: 'AWAITING_HANDOVER' }, candidates: [8] }, 7, 'cannot take this ride over'],
    ['a vehicle too small', { ride: { status: 'AWAITING_HANDOVER', seatsTaken: 3 }, candidates: [7], vehicle: false }, 7, 'with 3 seats'],
  ])('refuses %s', async (_case, fake, driverId, message) => {
    const { service } = setup(fake as Fake);
    await expect(service.takeOver(driverId, 9)).rejects.toThrow(message);
  });
});

describe('HandoverService.failIfDue', () => {
  const onBoard = {
    id: 21, riderId: 30, status: 'PICKED_UP', farePaisa: '30000', pricingSnapshot: {},
    pickupLat: 23.8, pickupLng: 90.4, dropLat: 23.8 + 5 * KM, dropLng: 90.4, pickedUpAt: new Date('2026-12-16T08:05:00Z'),
  };

  it('drops each passenger at the breakdown and charges only what they rode', async () => {
    const { service, settled, sqls } = setup({ ride: { status: 'AWAITING_HANDOVER' }, seats: [onBoard, { ...onBoard, id: 22, status: 'CONFIRMED' }] });
    const done = await service.failIfDue(9);
    expect(done).toEqual({ rideId: 9, refunds: [22], overpaid: [] });
    expect(settled).toHaveLength(1);
    expect(settled[0].farePaisa).toBeCloseTo(12_000, -2); // 2 of 5 km
    expect(settled[0].legs).toEqual([{ driverId: 4, weight: expect.any(Number) }]);
    expect(sqls.some((s) => s.includes("cancel_reason = 'HANDOVER_FAILED'"))).toBe(true);
  });

  it('does nothing while the window is open or someone holds the ride', async () => {
    const { service } = setup({ due: false });
    expect(await service.failIfDue(9)).toBeNull();
  });
});
