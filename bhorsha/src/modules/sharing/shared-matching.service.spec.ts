import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { PricingService } from '../pricing/pricing.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import type { RidesService } from '../trips/rides.service.js';
import { toJoinRequestView, type JoinRequestRow } from './join-request-views.js';
import { JoinRequestsService } from './join-requests.service.js';
import { SharedMatchingService } from './shared-matching.service.js';

// 0.001 degrees of latitude is about 111 m.
const lat = (north: number) => String(23.8 + north * 0.001);
const LNG = '90.400000';

/** A waiting Share booking (ride 50, rider 7) from 5 to 35 north, and whatever else the test adds. */
function world(over: { rides?: Array<Record<string, unknown>>; seats?: Array<Record<string, unknown>>; offers?: Array<Record<string, unknown>>; pending?: boolean; booking?: boolean } = {}) {
  const inserted: unknown[][] = [];
  const booking = {
    ride_id: 50, vehicle_type: 'CAR', passenger_id: 500, rider_id: 7, seats: 1,
    pickup_lat: lat(5), pickup_lng: LNG, drop_lat: lat(35), drop_lng: LNG, distance_m: 3400,
    locked_fare_paisa: '9000', ceiling_paisa: '15000', pricing_snapshot: { isShared: true, commissionBps: 1500 },
  };
  const rowsOf = (sql: string, p: unknown[]): unknown[] => {
    if (sql.startsWith('SELECT r.id AS ride_id\n  FROM rides r')) return over.booking === false ? [] : [{ ride_id: 50 }];
    if (sql.includes('FOR UPDATE OF r SKIP LOCKED')) return over.booking === false ? [] : [booking];
    if (sql.startsWith('SELECT id FROM join_requests WHERE rider_id')) return over.pending ? [{ id: 1 }] : [];
    if (sql.includes('FROM rides r\n  JOIN driver_profiles dp')) return over.rides ?? [];
    if (sql.includes('FROM ride_passengers\n WHERE ride_id = ANY')) {
      return (over.seats ?? []).filter((s) => (p[0] as number[]).includes(s.ride_id as number));
    }
    if (sql.includes('FROM route_offers o')) return over.offers ?? [];
    if (sql.startsWith('INSERT INTO join_requests')) {
      inserted.push(p);
      return [{ id: 900 + inserted.length }];
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  };
  const query = vi.fn((sql: string, params: unknown[] = [], structured?: boolean) => {
    const result = rowsOf(sql.trim(), params);
    return Promise.resolve(structured ? { records: result } : result);
  });
  const runner = {
    connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(), release: vi.fn(),
    query,
  };
  const dataSource = { createQueryRunner: () => runner, query: (sql: string, p: unknown[]) => query(sql, p) };
  const rideChanged = vi.fn();
  const joinRequestChanged = vi.fn();
  const config = { get: (_k: string, fallback: unknown) => fallback } as unknown as ConfigService;
  const service = new SharedMatchingService(dataSource as unknown as DataSource, { rideChanged, joinRequestChanged } as unknown as RealtimeService, config);
  return { service, inserted, rideChanged, joinRequestChanged };
}

/** A running shared ride whose driver is at `driverAt` north, carrying one rider to `dropAt` north. */
const ride = (id: number, driverAt: number, dropAt: number, rating: number | null = 4.5) => ({
  ride: { id, driver_id: id + 100, last_lat: lat(driverAt), last_lng: LNG, rating },
  seat: {
    ride_id: id, id: id * 10, status: 'PICKED_UP', pickup_lat: lat(driverAt - 5), pickup_lng: LNG,
    drop_lat: lat(dropAt), drop_lng: LNG, distance_m: Math.abs(dropAt - driverAt + 5) * 111,
  },
});

describe('SharedMatchingService', () => {
  it('asks the driver of the best ride, with the booked fare and what the match costs', async () => {
    const near = ride(1, 2, 40);
    const sideways = ride(2, 0, -20); // going the other way: refused by the caps
    const { service, inserted, rideChanged, joinRequestChanged } = world({ rides: [near.ride, sideways.ride], seats: [near.seat, sideways.seat] });
    expect(await service.tick()).toBe(1);
    expect(inserted).toHaveLength(1);
    const p = inserted[0];
    expect(p.slice(0, 5)).toEqual([1, null, 7, 101, 1]); // ride 1, its driver, the booking's rider and seats
    expect(p.slice(10, 13)).toEqual(['9000', '15000', JSON.stringify({ isShared: true, commissionBps: 1500 })]);
    expect(p[13]).toBe(12); // 12 s for the driver
    expect(p[14]).toBe(50); // the booking it came from
    expect(JSON.parse(p[15] as string)).toMatchObject({ kind: 'RIDE', coRiders: 1 });
    expect(rideChanged).toHaveBeenCalledWith(1);
    expect(rideChanged).toHaveBeenCalledWith(50);
    expect(joinRequestChanged).toHaveBeenCalledWith(expect.any(Number), 7, 101); // 12 s to answer: told at once
  });

  it('prefers the ride that adds less time; a tie goes to the better rated driver', async () => {
    const a = ride(1, 2, 40, 4.0);
    const b = ride(2, 2, 40, 4.9);
    const { service, inserted } = world({ rides: [a.ride, b.ride], seats: [a.seat, b.seat] });
    await service.tick();
    expect(inserted[0][0]).toBe(2);
  });

  it('asks a route offer that passes the pickup and the drop-off, in that order', async () => {
    const offer = (id: number, from: number, to: number, east = 0) => ({
      id, driver_id: id + 200, from_lat: lat(from), from_lng: LNG, to_lat: lat(to), to_lng: String(90.4 + east * 0.001),
      last_lat: null, last_lng: null, rating: null,
    });
    const backwards = world({ offers: [offer(3, 40, 0)] });
    expect(await backwards.service.tick()).toBe(0);
    const offside = world({ offers: [offer(4, 0, 40, 30)] }); // ends 3 km east: the drop-off is off its line
    expect(await offside.service.tick()).toBe(0);
    const along = world({ offers: [offer(5, 0, 45)] });
    expect(await along.service.tick()).toBe(1);
    expect(along.inserted[0].slice(0, 4)).toEqual([null, 5, 7, 205]);
  });

  it('does nothing when the rider already has a pending request, or the booking is gone', async () => {
    const near = ride(1, 2, 40);
    const pending = world({ rides: [near.ride], seats: [near.seat], pending: true });
    expect(await pending.service.matchBooking(50)).toBeNull();
    const gone = world({ rides: [near.ride], seats: [near.seat], booking: false });
    expect(await gone.service.matchBooking(50)).toBeNull();
    expect([...pending.inserted, ...gone.inserted]).toHaveLength(0);
  });

  it('leaves the booking to dispatch when nothing fits', async () => {
    const far = ride(1, 30, 60); // the driver is 2.8 km away: outside the radius
    const { service, inserted } = world({ rides: [far.ride], seats: [far.seat] });
    expect(await service.matchBooking(50)).toBeNull();
    expect(inserted).toHaveLength(0);
  });
});

describe('a matched join request', () => {
  it('shows both sides the added minutes, the ETAs and the co-riders', () => {
    const row = {
      id: 1, ride_id: 8, route_offer_id: null, rider_id: 7, driver_id: 20, initiated_by: 'RIDER', seats: 1,
      pickup_lat: '23.8', pickup_lng: '90.4', drop_lat: '23.83', drop_lng: '90.4', distance_m: 3400,
      quoted_fare_paisa: 9000, ceiling_paisa: 15000, pricing_snapshot: {}, status: 'PENDING',
      expires_at: new Date(Date.now() + 12_000), decided_at: null, created_at: new Date(),
      booking_ride_id: 50,
      match_info: { kind: 'RIDE', addedSeconds: 61, pickupEtaSeconds: 120, arrivalEtaSeconds: 700, coRiders: 2, stops: [] },
    } as JoinRequestRow;
    expect(toJoinRequestView(row)).toMatchObject({
      booking_ride_id: 50,
      match: { added_minutes: 2, pickup_eta_minutes: 2, arrival_eta_minutes: 12, co_riders: 2, extra_stops: 2 },
    });
    expect(toJoinRequestView({ ...row, booking_ride_id: null, match_info: null })).not.toHaveProperty('match');
  });
});

describe('JoinRequestsService with matched requests (R10)', () => {
  const rider: AuthUser = { id: 7, role: Role.RIDER, suspendedUntil: null };

  it("a rider's own request replaces what the matcher asked on their behalf", async () => {
    const query = vi.fn(async (sql: string, _params?: unknown[]) =>
      sql.includes('FROM rides r') || sql.includes('FROM route_offers o LEFT JOIN rides')
        ? [{ id: 2, driver_id: 20, vehicle_type: 'CAR', seats_offered: 3, status: 'OPEN', expired: false, ride_id: null, ride_status: null, ride_seats_free: null }]
        : [],
    );
    const service = new JoinRequestsService(
      { findLiveSeat: vi.fn(async () => undefined) } as unknown as RidesService,
      { priceTrip: vi.fn(async () => ({ farePaisa: 9000, ceilingPaisa: 15000, snapshot: {} })) } as unknown as PricingService,
      { query } as unknown as DataSource,
      { get: (_key: string, fallback: unknown) => fallback } as unknown as ConfigService,
      { assertOffered: vi.fn() } as never,
      { rideChanged: vi.fn(), joinRequestChanged: vi.fn() } as never,
      { genderOf: vi.fn().mockResolvedValue(null), assertMayJoin: vi.fn() } as never, // R16
    );
    await service
      .createJoinRequest(rider, { route_offer_id: 2, pickup_lat: 23.78, pickup_lng: 90.4, dropoff_lat: 23.79, dropoff_lng: 90.41 })
      .catch(() => undefined);
    const superseded = query.mock.calls.find(([sql]) => String(sql).includes('booking_ride_id IS NOT NULL'));
    expect(superseded?.[1]).toEqual([7]);
  });

  it("does not seat a rider whose booking stopped waiting since the matcher asked", async () => {
    const request = {
      id: 1, ride_id: 8, route_offer_id: null, rider_id: 7, driver_id: 20, initiated_by: 'RIDER', seats: 1,
      status: 'PENDING', expired: false, booking_ride_id: 50, pricing_snapshot: {},
    };
    const rows = (sql: string) => {
      if (sql.includes('FROM join_requests WHERE id = $1')) return [request];
      if (sql.includes('FROM users WHERE id = ANY')) return [{ id: 7, suspended_until: null }, { id: 20, suspended_until: null }];
      return [];
    };
    const query = vi.fn(async (sql: string, _p?: unknown[], structured?: boolean) => (structured ? { records: rows(sql) } : rows(sql)));
    const runner = { connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(), release: vi.fn(), query };
    const insertSeat = vi.fn();
    const service = new JoinRequestsService(
      { findLiveSeat: vi.fn(async () => undefined), insertSeat } as unknown as RidesService, // the booking was cancelled
      {} as PricingService,
      { createQueryRunner: () => runner, query } as unknown as DataSource,
      { get: (_key: string, fallback: unknown) => fallback } as unknown as ConfigService,
      { assertOffered: vi.fn() } as never,
      { rideChanged: vi.fn(), joinRequestChanged: vi.fn() } as never,
      { genderOf: vi.fn().mockResolvedValue(null), assertMayJoin: vi.fn() } as never, // R16
    );
    const driver: AuthUser = { id: 20, role: Role.DRIVER, suspendedUntil: null };
    await expect(service.respondJoinRequest(1, driver, true)).rejects.toThrow('no longer waiting');
    expect(insertSeat).not.toHaveBeenCalled();
  });
});
