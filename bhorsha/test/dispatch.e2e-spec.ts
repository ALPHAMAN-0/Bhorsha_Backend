import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { DispatchService } from '../src/modules/dispatch/dispatch.service.js';
import { LocationService } from '../src/modules/realtime/location.service.js';

/**
 * Dispatch (S10, README §11) end to end: offers one by one, then a wave of three; decline and
 * expiry; the first accept in a wave wins; "no drivers" and retry; re-dispatch after a driver
 * cancels; what the driver sees; the inspector and its permissions. Every account is created here
 * (x-user-id; ALLOW_X_USER_ID is switched on below) and the test moves the clock by editing
 * expires_at, then runs the dispatch job once, instead of waiting 12 s per offer.
 */

// vi.hoisted runs this before the imports above. ConfigModule reads the environment when AppModule
// is imported, so a value set in beforeAll comes too late for a variable that is already set (CI
// sets ALLOW_X_USER_ID=false, a .env may set the others).
vi.hoisted(() => {
  process.env.ALLOW_X_USER_ID = 'true';
  process.env.DRIVER_OFFLINE_AFTER_SECONDS = '600';
  process.env.DISPATCH_ENABLED = 'true';
});

type Body = any;
const run = String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
let seq = 0;

describe('Dispatch (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  let dispatch: DispatchService;
  let locations: LocationService;
  // A random spot in Dhaka, so earlier runs' rides are not "nearby" in the live store of this app.
  const spot = { lat: 23.74 + Math.random() * 0.08, lng: 90.37 + Math.random() * 0.06 };
  const away = { lat: spot.lat + 0.03, lng: spot.lng + 0.02 };

  const made: number[] = []; // the drivers of the running test

  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await db.query(sql, params))[0] as T;

  async function call(method: 'get' | 'post', path: string, userId: number, body?: object) {
    let req = request(app.getHttpServer())[method](`/api/v1${path}`).set('x-user-id', String(userId));
    if (method === 'post') {
      req = req.set('Idempotency-Key', randomUUID());
    }
    const res = body === undefined ? await req : await req.send(body);
    return { status: res.status, body: res.body as Body };
  }
  async function expectCall(status: number, method: 'get' | 'post', path: string, userId: number, body?: object) {
    const res = await call(method, path, userId, body);
    expect(res.status, `${method.toUpperCase()} ${path} -> ${JSON.stringify(res.body)}`).toBe(status);
    return res.body;
  }

  async function user(role: 'RIDER' | 'DRIVER' | 'SUPPORT', name: string): Promise<number> {
    seq += 1;
    const row = await one<{ id: number }>(
      `INSERT INTO users (full_name, phone, password_hash, role) VALUES ($1, $2, 'x', $3) RETURNING id`,
      [name, `+88013${run}${String(seq).padStart(2, '0')}`, role],
    );
    return row.id;
  }

  /** A verified, ONLINE driver with a CAR, live in the location store `metres` north of the pickup. */
  async function driverAt(name: string, metresNorth: number): Promise<number> {
    const id = await user('DRIVER', name);
    await db.query(
      `INSERT INTO driver_profiles (user_id, licence_no, verification, reviewed_by, reviewed_at, status,
                                    last_lat, last_lng, last_location_at)
       VALUES ($1, $2, 'VERIFIED', (SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1), now(),
               'ONLINE', $3, $4, now())`,
      [id, `DSP-${run}-${id}`, spot.lat + metresNorth / 111_000, spot.lng],
    );
    await db.query(`INSERT INTO vehicles (driver_id, type, reg_no, seats) VALUES ($1, 'CAR', $2, 3)`, [id, `DSP-${run}-${id}`]);
    await locations.record({ driverId: id, status: 'ONLINE', lat: spot.lat + metresNorth / 111_000, lng: spot.lng });
    made.push(id);
    return id;
  }

  const book = (riderId: number) =>
    call('post', '/rides', riderId, {
      origin_lat: spot.lat, origin_lng: spot.lng, dest_lat: away.lat, dest_lng: away.lng, origin: '12 Secret Road', destination: '99 Hidden Lane',
    });
  const attemptsOf = (rideId: number) =>
    db.query(`SELECT driver_id, status, mode, sequence FROM dispatch_attempts WHERE ride_id = $1 ORDER BY sequence`, [rideId]);
  /** As if the open offers had run out, and the dispatch job ran. */
  async function expireOpenOffers(rideId: number) {
    await db.query(`UPDATE dispatch_attempts SET expires_at = now() - interval '1 second' WHERE ride_id = $1 AND status = 'OFFERED'`, [rideId]);
    await dispatch.tick();
  }

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ logger: ['error'] });
    configureApp(app);
    await app.init();
    db = moduleFixture.get(DataSource);
    // Searches an aborted earlier run left behind would take this run's drivers.
    await db.query(
      `UPDATE rides SET dispatch_status = 'NO_DRIVERS', dispatch_finished_at = now()
        WHERE dispatch_status = 'SEARCHING' AND dispatch_started_at < now() - interval '30 seconds'`,
    );
    dispatch = moduleFixture.get(DispatchService);
    locations = moduleFixture.get(LocationService);
  }, 60_000);

  // A test's drivers go offline afterwards: the next test's search must not find them.
  afterEach(async () => {
    // ... and a search left running (an open offer) ends, so it cannot grab drivers of later tests.
    await db.query(
      `UPDATE dispatch_attempts SET status = 'WITHDRAWN', responded_at = now() WHERE status = 'OFFERED' AND driver_id = ANY ($1)`,
      [made],
    );
    await db.query(
      `UPDATE rides SET dispatch_status = 'NO_DRIVERS', dispatch_finished_at = now()
        WHERE dispatch_status = 'SEARCHING' AND id IN (SELECT ride_id FROM dispatch_attempts WHERE driver_id = ANY ($1))`,
      [made],
    );
    for (const id of made.splice(0)) {
      await db.query(`UPDATE driver_profiles SET status = 'OFFLINE' WHERE user_id = $1`, [id]);
      await locations.driverOffline(id);
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  it('offers to the nearest driver first; a decline moves on at once; 3 sequential offers then a wave of 3; the first accept wins', async () => {
    const riderId = await user('RIDER', 'Dispatch Rider');
    const supportId = await user('SUPPORT', 'Dispatch Support');
    // Seven drivers, nearer first (200 m apart): the first three go one by one, the next three together.
    const drivers: number[] = [];
    for (let i = 0; i < 7; i++) {
      drivers.push(await driverAt(`Dispatch Driver ${i + 1}`, 200 * (i + 1)));
    }

    const booked = await book(riderId);
    expect(booked.status).toBe(201);
    const rideId: number = booked.body.data.id;
    expect(booked.body.data).toMatchObject({ status: 'REQUESTED', dispatch_status: 'SEARCHING' });

    // Only the nearest driver holds an offer, and it shows the trip but not the addresses.
    const mine = await expectCall(200, 'get', '/dispatch/offers/my', drivers[0]);
    expect(mine.data).toHaveLength(1);
    const offer = mine.data[0];
    expect(offer).toMatchObject({ rideId, round: 1, sequence: 1, mode: 'SEQUENTIAL', priority: false, vehicleType: 'CAR', isShared: false });
    expect(offer.expiresInSeconds).toBeGreaterThan(0);
    expect(offer.expiresInSeconds).toBeLessThanOrEqual(12);
    expect(offer.fareTk).toBe(booked.body.data.passengers[0].fare_bdt);
    expect(offer.tripDistanceKm).toBeGreaterThan(3);
    expect(offer.pickupEtaSeconds).toBeGreaterThan(0);
    expect(offer.destinationArea).toEqual({
      lat: Math.round(away.lat * 100) / 100,
      lng: Math.round(away.lng * 100) / 100,
      approximate: true,
    });
    const text = JSON.stringify(offer);
    expect(text).not.toContain('Secret Road');
    expect(text).not.toContain('Hidden Lane');
    expect(text).not.toContain(String(spot.lat).slice(0, 8));
    expect((await expectCall(200, 'get', '/dispatch/offers/my', drivers[1])).data).toEqual([]);

    // The driver app's list shows the same ride; others see nothing, and cannot accept it.
    const open = await expectCall(200, 'get', '/rides/open', drivers[0]);
    expect(open.data.map((r: Body) => r.rideId)).toEqual([rideId]);
    expect(open.data[0].offer.offerId).toBe(offer.offerId);
    expect((await expectCall(200, 'get', '/rides/open', drivers[1])).data).toEqual([]);
    await expectCall(409, 'post', `/rides/${rideId}/accept`, drivers[1]);

    // Decline: the next driver is asked at once. Someone else's offer cannot be declined.
    await expectCall(404, 'post', `/dispatch/offers/${offer.offerId}/decline`, drivers[1]);
    await expectCall(403, 'get', '/dispatch/offers/my', riderId);
    await expectCall(200, 'post', `/dispatch/offers/${offer.offerId}/decline`, drivers[0]);
    await expectCall(409, 'post', `/dispatch/offers/${offer.offerId}/decline`, drivers[0]); // already answered
    expect((await expectCall(200, 'get', '/dispatch/offers/my', drivers[1])).data[0]).toMatchObject({ rideId, sequence: 2 });
    expect((await expectCall(200, 'get', '/dispatch/offers/my', drivers[0])).data).toEqual([]);
    await expectCall(409, 'post', `/rides/${rideId}/accept`, drivers[0]); // declined: no offer any more

    // The second offer runs out (the job moves on), the third is declined: then the wave.
    await expireOpenOffers(rideId);
    const third = (await expectCall(200, 'get', '/dispatch/offers/my', drivers[2])).data[0];
    expect(third).toMatchObject({ sequence: 3, mode: 'SEQUENTIAL' });
    await expectCall(409, 'post', `/rides/${rideId}/accept`, drivers[1]); // expired
    await expectCall(200, 'post', `/dispatch/offers/${third.offerId}/decline`, drivers[2]);
    const wave = drivers.slice(3, 6);
    for (const id of wave) {
      expect((await expectCall(200, 'get', '/dispatch/offers/my', id)).data[0]).toMatchObject({ mode: 'WAVE', rideId });
    }
    expect((await expectCall(200, 'get', '/dispatch/offers/my', drivers[6])).data).toEqual([]); // not in the wave

    // The wave accepts at the same moment: exactly one wins, the others get 409 and are withdrawn.
    const answers = await Promise.all(wave.map((id) => call('post', `/rides/${rideId}/accept`, id)));
    const statuses = answers.map((a) => a.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409, 409]);
    const winner = wave[answers.findIndex((a) => a.status === 200)];

    const ride = await expectCall(200, 'get', `/rides/${rideId}`, riderId);
    expect(ride.data).toMatchObject({ status: 'ACCEPTED', driver_id: winner, dispatch_status: 'ASSIGNED' });
    const rows = await attemptsOf(rideId);
    expect(rows.map((r: Body) => `${r.mode[0]}${r.sequence}:${r.status}`)).toEqual([
      'S1:DECLINED', 'S2:EXPIRED', 'S3:DECLINED',
      ...wave.map((id, i) => `W${4 + i}:${id === winner ? 'ACCEPTED' : 'WITHDRAWN'}`),
    ]);

    // The inspector (Support / Admin only), newest first and cursor-paged.
    const list = await expectCall(200, 'get', `/dispatch/attempts?rideId=${rideId}&limit=4`, supportId);
    expect(list.data.map((a: Body) => a.sequence)).toEqual([6, 5, 4, 3]);
    expect(list.data[0]).toEqual({
      id: expect.any(Number), rideId, driverId: wave[2], driverName: 'Dispatch Driver 6', round: 1, sequence: 6, mode: 'WAVE',
      status: expect.any(String), distanceM: expect.any(Number), etaSeconds: expect.any(Number),
      offeredAt: expect.any(String), expiresAt: expect.any(String), respondedAt: expect.anything(),
    });
    expect(list.meta.nextCursor).toBe(list.data[3].id);
    const next = await expectCall(200, 'get', `/dispatch/attempts?rideId=${rideId}&limit=4&cursor=${list.meta.nextCursor}`, supportId);
    expect(next.data.map((a: Body) => a.sequence)).toEqual([2, 1]);
    expect(next.meta.nextCursor).toBeNull();
    const declined = await expectCall(200, 'get', `/dispatch/attempts?rideId=${rideId}&status=DECLINED`, supportId);
    expect(declined.data.map((a: Body) => a.driverId).sort((a: number, b: number) => a - b)).toEqual([drivers[0], drivers[2]]);
    const ofDriver = await expectCall(200, 'get', `/dispatch/attempts?driverId=${drivers[1]}`, supportId);
    expect(ofDriver.data.every((a: Body) => a.driverId === drivers[1])).toBe(true);

    const detail = await expectCall(200, 'get', `/dispatch/rides/${rideId}`, supportId);
    expect(detail.data).toMatchObject({ rideId, rideStatus: 'ACCEPTED', dispatchStatus: 'ASSIGNED', startedAt: expect.any(String), finishedAt: expect.any(String) });
    expect(detail.data.attempts).toHaveLength(6);
    await expectCall(404, 'get', '/dispatch/rides/99999999', supportId);

    await expectCall(403, 'get', '/dispatch/attempts', riderId);
    await expectCall(403, 'get', '/dispatch/attempts', drivers[0]);
    await expectCall(403, 'get', `/dispatch/rides/${rideId}`, riderId);
    await expectCall(400, 'get', '/dispatch/attempts?status=LOST', supportId);
    await expectCall(400, 'get', '/dispatch/attempts?limit=0', supportId);
    await expectCall(400, 'get', '/dispatch/attempts?rideId=abc', supportId);
  }, 60_000);

  it('ends in "no drivers" when nobody takes it, and the rider can retry (only the rider, only then)', async () => {
    const riderId = await user('RIDER', 'Retry Rider');
    const otherRider = await user('RIDER', 'Other Rider');
    // Nobody online near this rider.
    const lonely = await call('post', '/rides', riderId, {
      origin_lat: spot.lat + 0.2, origin_lng: spot.lng + 0.2, dest_lat: spot.lat + 0.23, dest_lng: spot.lng + 0.2,
    });
    expect(lonely.status).toBe(201);
    const rideId: number = lonely.body.data.id;
    expect((await expectCall(200, 'get', `/rides/${rideId}`, riderId)).data).toMatchObject({ status: 'REQUESTED', dispatch_status: 'NO_DRIVERS' });

    await expectCall(403, 'post', `/rides/${rideId}/dispatch/retry`, otherRider);
    await expectCall(404, 'post', '/rides/99999999/dispatch/retry', riderId);

    // A driver turns up near the pickup: the retry offers it to them.
    const driverId = await user('DRIVER', 'Late Driver');
    made.push(driverId);
    await db.query(
      `INSERT INTO driver_profiles (user_id, licence_no, verification, reviewed_by, reviewed_at, status, last_lat, last_lng, last_location_at)
       VALUES ($1, $2, 'VERIFIED', (SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1), now(), 'ONLINE', $3, $4, now())`,
      [driverId, `LATE-${run}`, spot.lat + 0.2, spot.lng + 0.2],
    );
    await db.query(`INSERT INTO vehicles (driver_id, type, reg_no, seats) VALUES ($1, 'CAR', $2, 3)`, [driverId, `LATE-${run}`]);
    await locations.record({ driverId, status: 'ONLINE', lat: spot.lat + 0.2005, lng: spot.lng + 0.2 });

    const retried = await expectCall(200, 'post', `/rides/${rideId}/dispatch/retry`, riderId);
    expect(retried.data).toEqual({ rideId, dispatchStatus: 'SEARCHING', round: 2 });
    expect((await expectCall(200, 'get', '/dispatch/offers/my', driverId)).data[0]).toMatchObject({ rideId, round: 2, sequence: 1 });
    await expectCall(409, 'post', `/rides/${rideId}/dispatch/retry`, riderId); // searching now: nothing to retry

    // The one driver declines: nobody is left, so it ends in "no drivers" again.
    const offer = (await expectCall(200, 'get', '/dispatch/offers/my', driverId)).data[0];
    await expectCall(200, 'post', `/dispatch/offers/${offer.offerId}/decline`, driverId);
    expect((await expectCall(200, 'get', `/rides/${rideId}`, riderId)).data.dispatch_status).toBe('NO_DRIVERS');

    // The rider gives up: a cancelled ride cannot be retried.
    await expectCall(201, 'post', `/rides/${rideId}/cancel`, riderId);
    await expectCall(409, 'post', `/rides/${rideId}/dispatch/retry`, riderId);
  }, 60_000);

  it('withdraws the open offer when the rider cancels while it is searching', async () => {
    const riderId = await user('RIDER', 'Cancelling Rider');
    const driverId = await driverAt('Cancel Watcher', 150);
    const booked = await book(riderId);
    const rideId: number = booked.body.data.id;
    expect((await expectCall(200, 'get', '/dispatch/offers/my', driverId)).data).toHaveLength(1);
    await expectCall(201, 'post', `/rides/${rideId}/cancel`, riderId);
    expect((await expectCall(200, 'get', '/dispatch/offers/my', driverId)).data).toEqual([]);
    expect((await attemptsOf(rideId)).map((r: Body) => r.status)).toEqual(['WITHDRAWN']);
    expect((await one<Body>('SELECT dispatch_status FROM rides WHERE id = $1', [rideId])).dispatch_status).toBe('CANCELLED');
    await expectCall(409, 'post', `/rides/${rideId}/accept`, driverId);
  }, 60_000);

  it('re-dispatches at once, with priority, when the driver cancels after accepting, never to that driver again', async () => {
    const riderId = await user('RIDER', 'Redispatch Rider');
    const first = await driverAt('Quitting Driver', 100);
    const second = await driverAt('Next Driver', 400);
    const booked = await book(riderId);
    const rideId: number = booked.body.data.id;
    await expectCall(200, 'post', `/rides/${rideId}/accept`, first);
    await expectCall(200, 'post', `/rides/${rideId}/arrive`, first);

    const cancelled = await expectCall(201, 'post', `/rides/${rideId}/cancel`, first);
    expect(cancelled.data).toMatchObject({ status: 'REQUESTED', driver_id: null, dispatch_status: 'SEARCHING' });
    expect(cancelled.data.cancellation).toMatchObject({ fee_charged: false, reason: 'DRIVER_CANCELLED' });
    const ride = await one<Body>('SELECT status, driver_id, cancelled_by_driver_id, dispatch_round, dispatch_priority FROM rides WHERE id = $1', [rideId]);
    expect(ride).toMatchObject({ status: 'REQUESTED', driver_id: null, cancelled_by_driver_id: first, dispatch_round: 2, dispatch_priority: true });

    // The rider's seat is intact (no arrival, still CONFIRMED) and the next driver is asked, with priority.
    const seat = await one<Body>('SELECT status, arrived_at FROM ride_passengers WHERE ride_id = $1', [rideId]);
    expect(seat).toMatchObject({ status: 'CONFIRMED', arrived_at: null });
    expect((await expectCall(200, 'get', '/dispatch/offers/my', second)).data[0]).toMatchObject({ rideId, round: 2, priority: true });
    expect((await expectCall(200, 'get', '/dispatch/offers/my', first)).data).toEqual([]);

    // The driver who quit is not asked again, even when the next one declines and the search runs on.
    const offer = (await expectCall(200, 'get', '/dispatch/offers/my', second)).data[0];
    await expectCall(200, 'post', `/dispatch/offers/${offer.offerId}/decline`, second);
    expect((await expectCall(200, 'get', '/dispatch/offers/my', first)).data).toEqual([]);
    expect((await expectCall(200, 'get', `/rides/${rideId}`, riderId)).data.dispatch_status).toBe('NO_DRIVERS');
    await expectCall(409, 'post', `/rides/${rideId}/accept`, first);
    const rows = await db.query('SELECT driver_id, round, status FROM dispatch_attempts WHERE ride_id = $1 ORDER BY id', [rideId]);
    expect(rows.map((r: Body) => `${r.round}:${r.driver_id === first ? 'first' : 'second'}:${r.status}`)).toEqual(['1:first:ACCEPTED', '2:second:DECLINED']);
  }, 60_000);

  it('keeps busy, offline and suspended drivers and other vehicle types out of the offers', async () => {
    const riderId = await user('RIDER', 'Filter Rider');
    const busy = await driverAt('Busy Driver', 100);
    const suspended = await driverAt('Suspended Driver', 120);
    const offline = await driverAt('Offline Driver', 140);
    const bikeOnly = await driverAt('Bike Driver', 160);
    const good = await driverAt('Good Driver', 900);
    await db.query(`UPDATE users SET suspended_until = now() + interval '1 day' WHERE id = $1`, [suspended]);
    await db.query(`UPDATE driver_profiles SET status = 'OFFLINE' WHERE user_id = $1`, [offline]);
    await db.query(`UPDATE vehicles SET type = 'BIKE', seats = 1 WHERE driver_id = $1`, [bikeOnly]);
    await locations.record({ driverId: bikeOnly, status: 'ONLINE', lat: spot.lat + 160 / 111_000, lng: spot.lng });
    // A busy driver is in a ride of someone else.
    const other = await user('RIDER', 'Other Filter Rider');
    const first = await book(other);
    expect(first.status).toBe(201);
    await expectCall(200, 'post', `/rides/${first.body.data.id}/accept`, busy);

    const booked = await book(riderId);
    const rideId: number = booked.body.data.id;
    const rows = await attemptsOf(rideId);
    expect(rows.map((r: Body) => r.driver_id)).toEqual([good]);
  }, 60_000);
});
