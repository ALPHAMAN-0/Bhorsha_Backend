import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { DispatchService } from '../src/modules/dispatch/dispatch.service.js';
import { LocationService } from '../src/modules/realtime/location.service.js';
import { SharedMatchingService } from '../src/modules/sharing/shared-matching.service.js';
import { HandoverService } from '../src/modules/trips/handover.service.js';

/**
 * Roshni's driver features against the real database: documents (R6, FR-DR-1), heading home
 * (R8, FR-DR-4), sharing a solo ride (R9, FR-SH-4), automatic matching (R10, FR-SH-2), flood
 * reports (R11, FR-FL-1/3), complaint evidence (R12, FR-TS-1/2), breakdown handover (R13, FR-HO-1..5)
 * the ride chat with masked contact (R14, FR-TR-4), SOS by SMS with a live-tracking link (R15, FR-TR-5)
 * and women-only sharing (R16, FR-SH-9, switched on for this file only).
 * Callers are named with the development x-user-id header, like dispatch.e2e-spec.ts. Every place
 * sits in a random spot of north Dhaka so earlier runs' drivers and rides are not "nearby".
 */
vi.hoisted(() => {
  process.env.ALLOW_X_USER_ID = 'true';
  process.env.DRIVER_OFFLINE_AFTER_SECONDS = '600';
  process.env.DISPATCH_ENABLED = 'true';
});

type Body = any;
type Method = 'get' | 'post' | 'patch' | 'delete' | 'put';
const run = String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
let seq = 0;

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PDF = Buffer.from('%PDF-1.4\n%e2e\n');

describe('Driver features (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  let dispatch: DispatchService;
  let locations: LocationService;
  let matcher: SharedMatchingService;
  let handovers: HandoverService;
  let adminId: number;
  // North of the box the other suites use (lat 23.74-23.82): more than the 5 km dispatch radius
  // away, so the drivers left online here are never offered another suite's rides, nor theirs ours.
  const spot = { lat: 23.875 + Math.random() * 0.02, lng: 90.38 + Math.random() * 0.03 };
  const online: number[] = [];

  const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await db.query(sql, params))[0] as T;

  async function call(method: Method, path: string, userId: number, body?: object) {
    let req = request(app.getHttpServer())[method](`/api/v1${path}`).set('x-user-id', String(userId));
    if (method !== 'get') req = req.set('Idempotency-Key', randomUUID());
    const res = body === undefined ? await req : await req.send(body);
    return { status: res.status, body: res.body as Body, headers: res.headers, raw: res };
  }
  async function expectCall(status: number, method: Method, path: string, userId: number, body?: object) {
    const res = await call(method, path, userId, body);
    expect(res.status, `${method.toUpperCase()} ${path} -> ${JSON.stringify(res.body)}`).toBe(status);
    return res.body;
  }
  /** A GET whose body is a file (a PDF is not buffered by default). */
  function download(path: string, userId: number) {
    return request(app.getHttpServer())
      .get(`/api/v1${path}`)
      .set('x-user-id', String(userId))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  }
  function upload(userId: number, fields: Record<string, string>, file: Buffer, name: string) {
    let req = request(app.getHttpServer())
      .post('/api/v1/drivers/me/documents')
      .set('x-user-id', String(userId))
      .set('Idempotency-Key', randomUUID());
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    return req.attach('file', file, name);
  }

  async function user(role: 'RIDER' | 'DRIVER' | 'ADMIN', name: string): Promise<number> {
    seq += 1;
    const row = await one<{ id: number }>(
      `INSERT INTO users (full_name, phone, password_hash, role) VALUES ($1, $2, 'x', $3) RETURNING id`,
      [name, `+88014${run}${String(seq).padStart(2, '0')}`, role],
    );
    return row.id;
  }

  /** A verified driver with a CAR; ONLINE and live `metresNorth` of the spot when `live`. */
  async function driver(name: string, opts: { metresNorth?: number; live?: boolean } = {}) {
    const id = await user('DRIVER', name);
    const lat = spot.lat + (opts.metresNorth ?? 0) / 111_000;
    await db.query(
      `INSERT INTO driver_profiles (user_id, licence_no, verification, reviewed_by, reviewed_at, status,
                                    last_lat, last_lng, last_location_at)
       VALUES ($1, $2, 'VERIFIED', $3, now(), $4, $5, $6, now())`,
      [id, `RSH-${run}-${id}`, adminId, opts.live ? 'ONLINE' : 'OFFLINE', lat, spot.lng],
    );
    const vehicle = await one<{ id: number }>(
      `INSERT INTO vehicles (driver_id, type, reg_no, seats) VALUES ($1, 'CAR', $2, 3) RETURNING id`,
      [id, `RSH-${run}-${id}`],
    );
    if (opts.live) {
      await locations.record({ driverId: id, status: 'ONLINE', lat, lng: spot.lng });
      online.push(id);
    }
    return { id, vehicleId: vehicle.id };
  }

  beforeAll(async () => {
    process.env.WOMEN_ONLY_SHARING_ENABLED = 'true'; // R16 is off by default; this file's process only
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ logger: ['error'] });
    configureApp(app);
    await app.init();
    db = moduleFixture.get(DataSource);
    dispatch = moduleFixture.get(DispatchService);
    locations = moduleFixture.get(LocationService);
    matcher = moduleFixture.get(SharedMatchingService);
    handovers = moduleFixture.get(HandoverService);
    adminId = await user('ADMIN', 'E2E Roshni Admin');
  }, 60_000);

  afterEach(async () => {
    await db.query(
      `UPDATE dispatch_attempts SET status = 'WITHDRAWN', responded_at = now() WHERE status = 'OFFERED' AND driver_id = ANY ($1)`,
      [online],
    );
    await db.query(
      `UPDATE rides SET dispatch_status = 'NO_DRIVERS', dispatch_finished_at = now()
        WHERE dispatch_status = 'SEARCHING' AND id IN (SELECT ride_id FROM dispatch_attempts WHERE driver_id = ANY ($1))`,
      [online],
    );
    for (const id of online.splice(0)) {
      await db.query(`UPDATE driver_profiles SET status = 'OFFLINE' WHERE user_id = $1`, [id]);
      await locations.driverOffline(id);
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('documents (R6)', () => {
    it('upload, checklist, review queue, approve and reject, download for the owner only', async () => {
      const d = await driver('E2E Docs Driver');
      const other = await driver('E2E Docs Other');

      const first = await upload(d.id, { type: 'DRIVING_LICENCE' }, JPEG, 'licence.jpg');
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      expect(first.body.data).toMatchObject({ type: 'DRIVING_LICENCE', status: 'PENDING', content_type: 'image/jpeg' });

      // A second upload replaces the PENDING copy.
      const second = (await upload(d.id, { type: 'DRIVING_LICENCE' }, JPEG, 'licence-2.jpg')).body.data;
      const tax = await upload(d.id, { type: 'TAX_TOKEN', vehicle_id: String(d.vehicleId) }, PDF, 'tax.pdf');
      expect(tax.status).toBe(201);
      expect(tax.body.data.content_type).toBe('application/pdf');

      // Refusals: a fake image, a vehicle paper without the vehicle, someone else's vehicle.
      expect((await upload(d.id, { type: 'NATIONAL_ID' }, Buffer.from('MZ fake'), 'nid.jpg')).status).toBe(400);
      expect((await upload(d.id, { type: 'TAX_TOKEN' }, PDF, 'tax.pdf')).status).toBe(400);
      expect((await upload(d.id, { type: 'TAX_TOKEN', vehicle_id: String(other.vehicleId) }, PDF, 'tax.pdf')).status).toBe(404);

      const mine = (await expectCall(200, 'get', '/drivers/me/documents', d.id)).data;
      expect(mine).toMatchObject({ approved: 0, required: 5 });
      expect(mine.documents.map((x: Body) => x.id)).toEqual([tax.body.data.id, second.id]);

      const queue = await expectCall(200, 'get', '/driver-documents?limit=50', adminId);
      expect(queue.meta.total).toBeGreaterThanOrEqual(2);

      await expectCall(400, 'patch', `/driver-documents/${second.id}`, adminId, { decision: 'REJECTED' });
      await expectCall(403, 'patch', `/driver-documents/${second.id}`, d.id, { decision: 'APPROVED' });
      const approved = await expectCall(200, 'patch', `/driver-documents/${second.id}`, adminId, { decision: 'APPROVED' });
      expect(approved.data).toMatchObject({ status: 'APPROVED', reviewed_by: adminId });
      await expectCall(409, 'patch', `/driver-documents/${second.id}`, adminId, { decision: 'APPROVED' });
      await expectCall(200, 'patch', `/driver-documents/${tax.body.data.id}`, adminId, {
        decision: 'REJECTED',
        note: 'The tax token has expired',
      });

      const forAdmin = (await expectCall(200, 'get', `/drivers/${d.id}/documents`, adminId)).data;
      expect(forAdmin.documents).toHaveLength(3); // the superseded first copy too
      expect(forAdmin.vehicles).toEqual([{ id: d.vehicleId, type: 'CAR', reg_no: expect.any(String) }]);
      expect(forAdmin.checklist).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'DRIVING_LICENCE', status: 'APPROVED' }),
          expect.objectContaining({ type: 'TAX_TOKEN', status: 'REJECTED', review_note: 'The tax token has expired' }),
        ]),
      );
      await expectCall(403, 'get', `/drivers/${d.id}/documents`, other.id);

      const file = await call('get', `/driver-documents/${second.id}/file`, d.id);
      expect(file.status).toBe(200);
      expect(file.headers['content-type']).toContain('image/jpeg');
      expect(file.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.from(file.raw.body as Buffer).equals(JPEG)).toBe(true);
      expect((await call('get', `/driver-documents/${second.id}/file`, other.id)).status).toBe(404);
      expect((await call('get', `/driver-documents/${second.id}/file`, adminId)).status).toBe(200);

      const audit = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'DRIVER_DOCUMENT_REVIEWED' AND user_id = $1`,
        [adminId],
      );
      expect(audit.n).toBeGreaterThanOrEqual(2);
    });
  });

  describe('heading home (R8)', () => {
    it('2 uses a day; going offline ends one', async () => {
      const d = await driver('E2E Home Limit', { live: true });
      const home = { lat: spot.lat + 0.1, lng: spot.lng, label: 'Home' };
      const on = await expectCall(201, 'post', '/drivers/me/heading-home', d.id, home);
      expect(on.data).toMatchObject({ active: { label: 'Home' }, uses_today: 1, uses_left: 1 });
      await expectCall(409, 'post', '/drivers/me/heading-home', d.id, home);

      await expectCall(200, 'patch', '/drivers/me/status', d.id, { status: 'OFFLINE' });
      const row = await one<{ end_reason: string }>(
        `SELECT end_reason FROM heading_home_sessions WHERE driver_id = $1 ORDER BY id DESC LIMIT 1`,
        [d.id],
      );
      expect(row.end_reason).toBe('WENT_OFFLINE');

      await expectCall(201, 'post', '/drivers/me/heading-home', d.id, home);
      await expectCall(200, 'delete', '/drivers/me/heading-home', d.id);
      const spent = await call('post', '/drivers/me/heading-home', d.id, home);
      expect(spent.status).toBe(409);
      expect(spent.body.error?.message ?? spent.body.message).toContain('2 times a day');
      await expectCall(400, 'post', '/drivers/me/heading-home', d.id, { lat: 99, lng: 90 });
    });

    it('dispatch skips the nearer driver heading the other way and offers the one behind', async () => {
      const riderId = await user('RIDER', 'E2E Home Rider');
      const southbound = await driver('E2E Home South', { metresNorth: 200, live: true });
      const plain = await driver('E2E Home Plain', { metresNorth: 600, live: true });
      // Home is about 10 km south; the ride goes about 3 km north.
      await expectCall(201, 'post', '/drivers/me/heading-home', southbound.id, { lat: spot.lat - 0.09, lng: spot.lng });

      const booked = await expectCall(201, 'post', '/rides', riderId, {
        origin_lat: spot.lat,
        origin_lng: spot.lng,
        dest_lat: spot.lat + 0.027,
        dest_lng: spot.lng,
        origin: 'E2E',
        destination: 'E2E',
      });
      const attempts: Array<{ driver_id: number }> = await db.query(
        `SELECT driver_id FROM dispatch_attempts WHERE ride_id = $1 AND status = 'OFFERED'`,
        [booked.data.id],
      );
      expect(attempts.map((a) => a.driver_id)).toEqual([plain.id]);
      expect((await expectCall(200, 'get', '/dispatch/offers/my', southbound.id)).data).toEqual([]);
      void dispatch;
    });
  });

  /** A rider books a solo CAR next to the driver, and the driver accepts it. */
  async function soloRide(name: string) {
    const riderId = await user('RIDER', `${name} Rider`);
    const d = await driver(`${name} Driver`, { metresNorth: 100, live: true });
    const booked = await expectCall(201, 'post', '/rides', riderId, {
      origin_lat: spot.lat,
      origin_lng: spot.lng,
      dest_lat: spot.lat + 0.05,
      dest_lng: spot.lng,
      vehicle_type: 'CAR',
      origin: 'E2E',
      destination: 'E2E',
    });
    const rideId = booked.data.id as number;
    await expectCall(200, 'post', `/rides/${rideId}/accept`, d.id);
    return { riderId, driverId: d.id, rideId };
  }

  /** The matcher's request for a booking (made by the job or by this call, whichever came first). */
  async function matchedRequest(bookingId: number) {
    await matcher.matchBooking(bookingId);
    // The 2 s job may hold the booking at this moment (SKIP LOCKED makes this call step aside):
    // then its request appears once the job commits.
    return vi.waitFor(
      async () => {
        const row = await one<{ id: number; ride_id: number; driver_id: number; match_info: Body; expires_at: Date }>(
          `SELECT id, ride_id, driver_id, match_info, expires_at FROM join_requests WHERE booking_ride_id = $1`,
          [bookingId],
        );
        if (!row) throw new Error(`No join request for booking ${bookingId} yet`);
        return row;
      },
      { timeout: 5_000, interval: 100 },
    );
  }

  describe('share a solo ride (R9)', () => {
    it('the rider says yes: the ride opens for sharing and the fare drops at once', async () => {
      const { riderId, driverId, rideId } = await soloRide('E2E Share Yes');
      const before = await one<{ fare: string }>(`SELECT locked_fare_paisa AS fare FROM ride_passengers WHERE ride_id = $1`, [rideId]);

      await expectCall(403, 'post', `/rides/${rideId}/share-prompt`, riderId);
      const asked = (await expectCall(201, 'post', `/rides/${rideId}/share-prompt`, driverId)).data;
      expect(asked).toMatchObject({ status: 'PENDING', solo_fare_tk: Number(before.fare) / 100 });
      expect(asked.shared_fare_tk).toBeLessThan(asked.solo_fare_tk);
      await expectCall(409, 'post', `/rides/${rideId}/share-prompt`, driverId); // once per ride

      expect((await expectCall(200, 'get', `/rides/${rideId}/share-prompt`, riderId)).data.seconds_left).toBeGreaterThan(50);
      const yes = (await expectCall(200, 'post', `/share-prompts/${asked.id}/accept`, riderId)).data;
      expect(yes.status).toBe('ACCEPTED');

      const ride = await one<{ is_shared: boolean; seats_free: number; seats_total: number }>(
        `SELECT is_shared, seats_free, seats_total FROM rides WHERE id = $1`,
        [rideId],
      );
      expect(ride).toMatchObject({ is_shared: true, seats_free: ride.seats_total - 1 });
      const after = await one<{ fare: string; snap: Body }>(
        `SELECT locked_fare_paisa AS fare, pricing_snapshot AS snap FROM ride_passengers WHERE ride_id = $1`,
        [rideId],
      );
      expect(Number(after.fare)).toBe(Math.round(asked.shared_fare_tk * 100));
      expect(after.snap).toMatchObject({ sharePromptId: asked.id, soloFarePaisa: Number(before.fare) });
      await expectCall(409, 'post', `/share-prompts/${asked.id}/accept`, riderId);
    });

    it('no answer in 60 s is a no: nothing changes', async () => {
      const { riderId, driverId, rideId } = await soloRide('E2E Share Late');
      const asked = (await expectCall(201, 'post', `/rides/${rideId}/share-prompt`, driverId)).data;
      await db.query(
        `UPDATE share_prompts SET created_at = now() - interval '2 minutes', expires_at = now() - interval '1 second' WHERE id = $1`,
        [asked.id],
      );
      await expectCall(409, 'post', `/share-prompts/${asked.id}/accept`, riderId);
      expect((await expectCall(200, 'get', `/rides/${rideId}/share-prompt`, driverId)).data.status).toBe('EXPIRED');
      const ride = await one<{ is_shared: boolean }>(`SELECT is_shared FROM rides WHERE id = $1`, [rideId]);
      expect(ride.is_shared).toBe(false);
    });
  });

  describe('automatic matching (R10)', () => {
    const shareTrip = (fromNorth: number, toNorth: number) => ({
      origin_lat: spot.lat + fromNorth / 111_000,
      origin_lng: spot.lng,
      dest_lat: spot.lat + toNorth / 111_000,
      dest_lng: spot.lng,
      vehicle_type: 'CAR',
      is_shared: true,
      origin: 'E2E',
      destination: 'E2E',
    });

    /** A running shared ride: rider A booked Share 0 m -> 5 km north and the driver accepted it. */
    async function runningSharedRide(name: string) {
      const riderA = await user('RIDER', `${name} A`);
      const d = await driver(`${name} Driver`, { metresNorth: 100, live: true });
      const booked = await expectCall(201, 'post', '/rides', riderA, shareTrip(0, 5_000));
      await expectCall(200, 'post', `/rides/${booked.data.id}/accept`, d.id);
      return { driverId: d.id, rideId: booked.data.id as number };
    }

    it('a Share booking going the same way is offered to the running ride; the driver accepts and the rider moves', async () => {
      const { driverId, rideId } = await runningSharedRide('E2E Match Yes');
      const riderB = await user('RIDER', 'E2E Match Yes B');
      const bookingB = (await expectCall(201, 'post', '/rides', riderB, shareTrip(300, 4_000))).data.id as number;

      const request = await matchedRequest(bookingB);
      expect(request).toMatchObject({ ride_id: rideId, driver_id: driverId });
      expect(request.match_info).toMatchObject({ kind: 'RIDE', coRiders: 1 });
      const seen = (await expectCall(200, 'get', '/join-requests/my', driverId)).data.find((r: Body) => r.id === request.id);
      expect(seen).toMatchObject({ booking_ride_id: bookingB, match: { co_riders: 1, extra_stops: 2 } });

      await expectCall(201, 'post', `/join-requests/${request.id}/accept`, driverId);
      const seatB = await one<{ ride_id: number; status: string }>(
        `SELECT ride_id, status FROM ride_passengers WHERE rider_id = $1 AND status = 'CONFIRMED'`,
        [riderB],
      );
      expect(seatB.ride_id).toBe(rideId);
      const old = await one<{ status: string; cancel_reason: string }>(`SELECT status, cancel_reason FROM rides WHERE id = $1`, [bookingB]);
      expect(old).toMatchObject({ status: 'CANCELLED', cancel_reason: 'JOINED_ANOTHER_RIDE' });
    });

    it('a route offer ends with the ride riders joined through it, so the driver can make a new one', async () => {
      const d = await driver('E2E Offer Ends', { live: true });
      const vehicle = await one<{ id: number }>('SELECT id FROM vehicles WHERE driver_id = $1', [d.id]);
      const offer = {
        vehicleId: vehicle.id, fromLat: spot.lat, fromLng: spot.lng, toLat: spot.lat + 5 / 111, toLng: spot.lng, seatsOffered: 2,
      };
      const first = (await expectCall(201, 'post', '/route-offers', d.id, offer)).data;
      const riderId = await user('RIDER', 'E2E Offer Ends Rider');
      const asked = await expectCall(201, 'post', '/join-requests', riderId, {
        route_offer_id: first.id, pickup_lat: spot.lat, pickup_lng: spot.lng, dropoff_lat: spot.lat + 4 / 111, dropoff_lng: spot.lng,
      });
      await expectCall(201, 'post', `/join-requests/${asked.data.id}/accept`, d.id);
      const mine = (await expectCall(200, 'get', '/route-offers/my', d.id)).data;
      expect(mine).toMatchObject({ id: first.id, rideId: expect.any(Number) });
      await expectCall(409, 'post', '/route-offers', d.id, offer); // still open for one more rider

      await expectCall(201, 'post', `/rides/${mine.rideId}/cancel`, d.id);
      expect((await expectCall(200, 'get', '/route-offers/my', d.id)).data).toBeNull();
      const next = (await expectCall(201, 'post', '/route-offers', d.id, offer)).data;
      expect(next).toMatchObject({ status: 'OPEN', rideId: null });
      await expectCall(200, 'delete', `/route-offers/${next.id}`, d.id);
    });

    it("the driver's own invite replaces the matcher's request for the same rider", async () => {
      const { driverId, rideId } = await runningSharedRide('E2E Match Invite');
      const riderE = await user('RIDER', 'E2E Match Invite E');
      const bookingE = (await expectCall(201, 'post', '/rides', riderE, shareTrip(300, 4_000))).data.id as number;
      const matched = await matchedRequest(bookingE);

      const invite = await expectCall(201, 'post', `/rides/${rideId}/invites`, driverId, { waitingRideId: bookingE });
      expect(invite.data).toMatchObject({ initiatedBy: 'DRIVER', riderId: riderE, status: 'PENDING' });
      const old = await one<{ status: string }>(`SELECT status FROM join_requests WHERE id = $1`, [matched.id]);
      expect(old.status).toBe('EXPIRED');
      expect(await matcher.matchBooking(bookingE)).toBeNull(); // the rider has a pending invite now
      // Left waiting, it could take the seat another test counts on (also in the next run of this file).
      await expectCall(201, 'post', `/rides/${bookingE}/cancel`, riderE);
    });

    it('a booking going the other way is left to dispatch, and a cancelled booking is never seated', async () => {
      const { driverId } = await runningSharedRide('E2E Match No');
      const riderC = await user('RIDER', 'E2E Match No C');
      const southbound = (await expectCall(201, 'post', '/rides', riderC, shareTrip(200, -4_000))).data.id as number;
      expect(await matcher.matchBooking(southbound)).toBeNull();
      expect(await one(`SELECT id FROM join_requests WHERE booking_ride_id = $1`, [southbound])).toBeUndefined();
      await expectCall(201, 'post', `/rides/${southbound}/cancel`, riderC);

      const riderD = await user('RIDER', 'E2E Match No D');
      const bookingD = (await expectCall(201, 'post', '/rides', riderD, shareTrip(300, 4_000))).data.id as number;
      const request = await matchedRequest(bookingD);
      await expectCall(201, 'post', `/rides/${bookingD}/cancel`, riderD);
      await expectCall(409, 'post', `/join-requests/${request.id}/accept`, driverId);
    });
  });

  describe('flood reports (R11)', () => {
    it('a report blocks bikes once 3 people confirm it, a denial undoes it, and the Admin removes a false one', async () => {
      const water = { lat: spot.lat + 0.01, lng: spot.lng };
      const at = (metresNorth: number) => ({ lat: water.lat + metresNorth / 111_000, lng: water.lng });
      // A 2 km east-west route straight through the water.
      const quoteUrl =
        `/rides/quote?vehicle_type=BIKE&distance_km=2&origin_lat=${water.lat}&origin_lng=${water.lng - 0.01}` +
        `&dest_lat=${water.lat}&dest_lng=${water.lng + 0.01}`;
      const nearbyUrl = `/flood-reports/nearby?lat=${water.lat}&lng=${water.lng}&radius_km=1`;
      const [reporter, b, c, d, far] = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((n) => user('RIDER', `E2E Flood ${n}`)));

      const made = await expectCall(201, 'post', '/flood-reports', reporter, { ...water, note: 'E2E knee deep' });
      expect(made.data).toMatchObject({ confirmed: false, confirmations: 1, mine: true, voting_open: true });
      const id = made.data.id as number;
      await expectCall(409, 'post', '/flood-reports', b, at(50)); // 50 m away: vote on that one instead
      await expectCall(400, 'post', '/flood-reports', b, { ...at(300), note: '<b>deep</b>' });
      expect((await expectCall(200, 'get', quoteUrl, b)).data.blocked).toEqual({});

      await expectCall(403, 'post', `/flood-reports/${id}/votes`, far, { ...at(800), vote: 'CONFIRM' });
      await expectCall(409, 'post', `/flood-reports/${id}/votes`, reporter, { ...water, vote: 'CONFIRM' });
      await expectCall(200, 'post', `/flood-reports/${id}/votes`, b, { ...at(100), vote: 'CONFIRM' });
      await expectCall(409, 'post', `/flood-reports/${id}/votes`, b, { ...at(100), vote: 'DENY' }); // one vote each
      const confirmed = await expectCall(200, 'post', `/flood-reports/${id}/votes`, c, { ...at(-200), vote: 'CONFIRM' });
      expect(confirmed.data).toMatchObject({ confirmed: true, confirmations: 3, my_vote: 'CONFIRM' });

      const blocked = await expectCall(200, 'get', quoteUrl, b);
      expect(blocked.data.vehicle_types_offered).toEqual(['CAR', 'CNG']);
      expect(blocked.data.blocked.BIKE).toContain('E2E knee deep');
      const seen = (await expectCall(200, 'get', nearbyUrl, b)).data.find((r: Body) => r.id === id);
      expect(seen).toMatchObject({ confirmed: true, mine: false, my_vote: 'CONFIRM' });
      expect(seen).not.toHaveProperty('reporter_id');

      await expectCall(200, 'post', `/flood-reports/${id}/votes`, d, { ...at(10), vote: 'DENY' });
      expect((await expectCall(200, 'get', quoteUrl, b)).data.blocked).toEqual({});

      await expectCall(403, 'delete', `/flood-reports/${id}`, b, { reason: 'Dry road' });
      const staff = (await expectCall(200, 'get', '/flood-reports?active=true&limit=50', adminId)).data.find((r: Body) => r.id === id);
      expect(staff).toMatchObject({ reporter_id: reporter, confirms: 2, denials: 1, active: true });
      const removed = await expectCall(200, 'delete', `/flood-reports/${id}`, adminId, { reason: 'E2E: dry road' });
      expect(removed.data).toMatchObject({ active: false, removed_by: adminId, removal_reason: 'E2E: dry road' });
      await expectCall(409, 'delete', `/flood-reports/${id}`, adminId, { reason: 'E2E: dry road' });
      expect((await expectCall(200, 'get', nearbyUrl, b)).data.some((r: Body) => r.id === id)).toBe(false);
    });
  });

  describe('complaint evidence (R12)', () => {
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    function attach(caseId: number, userId: number, file: Buffer, name: string, caption?: string) {
      let req = request(app.getHttpServer()).post(`/api/v1/cases/${caseId}/evidence`).set('x-user-id', String(userId));
      if (caption) req = req.field('caption', caption);
      return req.attach('file', file, name);
    }

    it('the reporter attaches evidence, it cannot change, and an officer exports the case as a PDF', async () => {
      const reporter = await user('RIDER', 'E2E Evidence Rider');
      const subject = await user('DRIVER', 'E2E Evidence Driver');
      const stranger = await user('RIDER', 'E2E Evidence Stranger');
      const opened = await expectCall(201, 'post', '/cases', reporter, {
        type: 'CONDUCT', description: 'E2E: the driver shouted at me', subjectId: subject,
      });
      const caseId = opened.data.id as number;

      const added = await attach(caseId, reporter, PNG, 'shouting.png', 'Screenshot of the chat');
      expect(added.status, JSON.stringify(added.body)).toBe(201);
      expect(added.body.data).toMatchObject({
        case_id: caseId, file_name: 'shouting.png', content_type: 'image/png', caption: 'Screenshot of the chat',
        sha256: createHash('sha256').update(PNG).digest('hex'), uploaded_by: reporter,
      });
      const evidenceId = added.body.data.id as number;
      expect((await attach(caseId, stranger, PNG, 'x.png')).status).toBe(403);
      expect((await attach(caseId, reporter, Buffer.from('MZ\x90\x00'), 'virus.png')).status).toBe(400);

      expect((await expectCall(200, 'get', `/cases/${caseId}/evidence`, reporter)).data).toHaveLength(1);
      await expectCall(403, 'get', `/cases/${caseId}/evidence`, stranger);
      const file = await call('get', `/cases/${caseId}/evidence/${evidenceId}/file`, adminId);
      expect(file.headers['content-type']).toContain('image/png');
      expect(Buffer.from(file.raw.body as Buffer).equals(PNG)).toBe(true);
      await expect(db.query(`UPDATE case_evidence SET caption = 'changed' WHERE id = $1`, [evidenceId])).rejects.toThrow('append-only');

      expect((await download(`/cases/${caseId}/evidence-pack`, reporter)).status).toBe(403);
      const pack = await download(`/cases/${caseId}/evidence-pack`, adminId);
      expect(pack.status).toBe(200);
      expect(pack.headers['content-type']).toContain('application/pdf');
      expect(pack.headers['content-disposition']).toContain(`case-${caseId}-evidence-pack.pdf`);
      expect((pack.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      const audited = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'EVIDENCE_PACK_EXPORTED' AND entity_id = $1 AND user_id = $2`,
        [String(caseId), adminId],
      );
      expect(audited.n).toBe(1);

      await expectCall(200, 'delete', `/cases/${caseId}`, reporter); // withdrawn: the case is final
      expect((await attach(caseId, reporter, PNG, 'late.png')).status).toBe(409);
    });
  });

  describe('breakdown handover (R13)', () => {
    const north = (metres: number) => ({ lat: spot.lat + metres / 111_000, lng: spot.lng });

    /** A solo ride 0 -> about 5.5 km north, with its rider on board. */
    async function rideUnderWay(name: string) {
      const ride = await soloRide(name);
      const seat = await one<{ id: number; pickup_pin: string }>(
        `SELECT id, pickup_pin FROM ride_passengers WHERE ride_id = $1`,
        [ride.rideId],
      );
      await expectCall(409, 'post', `/rides/${ride.rideId}/breakdown`, ride.driverId, north(0)); // not under way yet
      await expectCall(200, 'post', `/rides/${ride.rideId}/arrive`, ride.driverId);
      await expectCall(200, 'post', `/rides/${ride.rideId}/passengers/${seat.id}/pickup`, ride.driverId, { pin: seat.pickup_pin });
      return { ...ride, seatId: seat.id };
    }

    /** What a driver's earnings account got from the fare of one seat. */
    async function earningsFrom(seatId: number, driverId: number): Promise<number> {
      const row = await one<{ paisa: string | null }>(
        `SELECT sum(abs(e.amount_paisa)) AS paisa
           FROM ledger_entries e
           JOIN ledger_transfers t ON t.id = e.transfer_id
           JOIN ledger_accounts a ON a.id = e.account_id
          WHERE t.ride_passenger_id = $1 AND a.kind = 'DRIVER_EARNINGS' AND a.owner_user_id = $2`,
        [seatId, driverId],
      );
      return Number(row.paisa ?? 0);
    }

    it('one nearby driver takes over at the same fare, and the fare is split by distance', async () => {
      const { riderId, driverId, rideId, seatId } = await rideUnderWay('E2E Breakdown');
      const b = await driver('E2E Handover B', { metresNorth: 2_100, live: true });
      const c = await driver('E2E Handover C', { metresNorth: 2_200, live: true });
      const fare = Number((await one<{ f: string }>(`SELECT locked_fare_paisa AS f FROM ride_passengers WHERE id = $1`, [seatId])).f);

      await expectCall(403, 'post', `/rides/${rideId}/breakdown`, riderId, north(2_000));
      await expectCall(403, 'post', `/rides/${rideId}/breakdown`, b.id, north(2_000));
      const reported = (await expectCall(200, 'post', `/rides/${rideId}/breakdown`, driverId, { ...north(2_000), note: 'Engine overheated' })).data;
      expect(reported).toMatchObject({ ride_status: 'AWAITING_HANDOVER', handover_status: 'WAITING' });
      expect(reported.drivers_told).toBeGreaterThanOrEqual(2);
      expect(reported.seconds_left).toBeGreaterThan(590);
      await expectCall(409, 'post', `/rides/${rideId}/handover/accept`, driverId); // not their own breakdown
      expect((await expectCall(200, 'get', '/handovers/open', b.id)).data.map((h: Body) => h.ride_id)).toContain(rideId);

      // Two drivers press accept at once: exactly one wins (FR-HO-2).
      const tries = await Promise.all([b.id, c.id].map((id) => call('post', `/rides/${rideId}/handover/accept`, id)));
      expect(tries.map((t) => t.status).sort((a, b) => a - b)).toEqual([200, 409]);
      const winner = tries[0].status === 200 ? b.id : c.id;
      const loser = winner === b.id ? c.id : b.id;
      const ride = await one<{ status: string; driver_id: number }>(`SELECT status, driver_id FROM rides WHERE id = $1`, [rideId]);
      expect(ride).toEqual({ status: 'IN_PROGRESS', driver_id: winner });
      const loserRides = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM rides WHERE driver_id = $1 AND status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS', 'AWAITING_HANDOVER')`,
        [loser],
      );
      expect(loserRides.n).toBe(0);

      const seen = (await expectCall(200, 'get', `/rides/${rideId}/handover`, riderId)).data;
      expect(seen.handover_status).toBe('TAKEN');
      expect(seen.legs.map((l: Body) => l.driver_id)).toEqual([driverId, winner]);
      expect(seen.legs[0].note).toBe('Engine overheated');
      await expectCall(403, 'get', `/rides/${rideId}/handover`, await user('RIDER', 'E2E Handover Stranger'));

      // The new driver drops the rider off at the same fare; the first driver keeps their share (FR-HO-3).
      await expectCall(403, 'post', `/rides/${rideId}/passengers/${seatId}/dropoff`, driverId); // not their ride now
      const dropped = (await expectCall(200, 'post', `/rides/${rideId}/passengers/${seatId}/dropoff`, winner)).data;
      expect(dropped.fareTk).toBe(fare / 100);
      const first = await earningsFrom(seatId, driverId);
      expect(first / fare).toBeGreaterThan(0.25); // about 2 of the 5.5 km, less the commission
      expect(first / fare).toBeLessThan(0.37);
      await expect(db.query(`DELETE FROM ride_legs WHERE ride_id = $1`, [rideId])).rejects.toThrow('never deleted');
    });

    it('nobody takes over in 10 minutes: the ride ends and the rider pays only for what they rode', async () => {
      const { riderId, driverId, rideId, seatId } = await rideUnderWay('E2E Breakdown Alone');
      const fare = Number((await one<{ f: string }>(`SELECT locked_fare_paisa AS f FROM ride_passengers WHERE id = $1`, [seatId])).f);
      await expectCall(200, 'post', `/rides/${rideId}/breakdown`, driverId, north(2_000));
      expect(await handovers.failIfDue(rideId)).toBeNull(); // still inside the window

      await db.transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`); // past the guard: tests only
        await m.query(
          `UPDATE ride_legs SET started_at = started_at - interval '11 minutes', broke_down_at = broke_down_at - interval '11 minutes'
            WHERE ride_id = $1`,
          [rideId],
        );
        await m.query(
          `UPDATE ride_passengers SET arrived_at = arrived_at - interval '11 minutes', picked_up_at = picked_up_at - interval '11 minutes'
            WHERE id = $1`,
          [seatId],
        );
      });
      await handovers.failIfDue(rideId); // the job may have done it first: the result is the same

      const ride = await one<{ status: string; cancel_reason: string }>(`SELECT status, cancel_reason FROM rides WHERE id = $1`, [rideId]);
      expect(ride).toEqual({ status: 'CANCELLED', cancel_reason: 'HANDOVER_FAILED' });
      const seat = await one<{ status: string; f: string; snap: Body }>(
        `SELECT status, locked_fare_paisa AS f, pricing_snapshot AS snap FROM ride_passengers WHERE id = $1`,
        [seatId],
      );
      const failed = seat.snap.handoverFailed;
      expect(seat.status).toBe('DROPPED');
      expect(failed.lockedFarePaisa).toBe(fare);
      expect(Number(seat.f)).toBe(failed.farePaisa);
      expect(failed.riddenM / (failed.riddenM + failed.leftM)).toBeCloseTo(2 / 5.55, 1);
      expect(Number(seat.f)).toBeLessThan(fare * 0.4);
      expect(await earningsFrom(seatId, driverId)).toBe(0); // cash: the one driver collects it all
      const cash = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM ledger_transfers WHERE ride_passenger_id = $1 AND kind = 'CASH_FARE'`,
        [seatId],
      );
      expect(cash.n).toBe(1);
      expect((await expectCall(200, 'get', `/rides/${rideId}/handover`, riderId)).data.handover_status).toBe('FAILED');
      // Nobody answered a drop-off here, so the ride itself says what cash the driver takes.
      for (const viewer of [driverId, riderId]) {
        const [passenger] = (await expectCall(200, 'get', `/rides/${rideId}`, viewer)).data.passengers;
        expect(passenger.payment).toEqual({ cash_bdt: failed.farePaisa / 100, bkash_bdt: 0, credit_used_bdt: 0, fees_bdt: 0 });
      }
    });
  });

  describe('ride chat (R14)', () => {
    it('the rider and the driver talk with phone numbers hidden, and the chat closes with the ride', async () => {
      const { riderId, driverId, rideId } = await soloRide('E2E Chat');
      const stranger = await user('RIDER', 'E2E Chat Stranger');
      const otherDriver = (await driver('E2E Chat Other Driver')).id;
      const support = await user('ADMIN', 'E2E Chat Admin');

      const asked = (await expectCall(201, 'post', `/rides/${rideId}/chat`, riderId, { text: 'At gate 2, call 01712-345678' })).data;
      expect(asked).toMatchObject({ from: 'RIDER', rider_id: riderId, text: 'At gate 2, call [number hidden]', masked: true });
      await expectCall(400, 'post', `/rides/${rideId}/chat`, driverId, { text: 'Coming' }); // which rider?
      const answered = (await expectCall(201, 'post', `/rides/${rideId}/chat`, driverId, { text: 'Coming in 3 minutes', rider_id: riderId })).data;
      expect(answered).toMatchObject({ from: 'DRIVER', masked: false });

      await expectCall(404, 'post', `/rides/${rideId}/chat`, stranger, { text: 'hi' });
      await expectCall(403, 'post', `/rides/${rideId}/chat`, otherDriver, { text: 'hi', rider_id: riderId });
      await expectCall(403, 'post', `/rides/${rideId}/chat`, support, { text: 'hi', rider_id: riderId });
      await expectCall(400, 'post', `/rides/${rideId}/chat`, riderId, { text: 'x'.repeat(501) });

      const thread = (await expectCall(200, 'get', `/rides/${rideId}/chat`, riderId)).data;
      expect(thread.map((m: Body) => m.from)).toEqual(['RIDER', 'DRIVER']);
      expect((await expectCall(200, 'get', `/rides/${rideId}/chat?after_id=${asked.id}`, riderId)).data).toHaveLength(1);
      expect((await expectCall(200, 'get', `/rides/${rideId}/chat?rider_id=${riderId}`, support)).data).toHaveLength(2);
      const raw = await one<{ n: number }>(`SELECT count(*)::int AS n FROM ride_messages WHERE ride_id = $1 AND body LIKE '%345678%'`, [rideId]);
      expect(raw.n).toBe(0); // the number was never stored
      await expect(db.query(`UPDATE ride_messages SET body = 'edited' WHERE id = $1`, [asked.id])).rejects.toThrow('append-only');

      await expectCall(201, 'post', `/rides/${rideId}/cancel`, riderId);
      await expectCall(409, 'post', `/rides/${rideId}/chat`, riderId, { text: 'sorry' });
      expect((await expectCall(200, 'get', `/rides/${rideId}/chat`, riderId)).data).toHaveLength(2); // still readable
    });
  });

  describe('SOS by SMS (R15)', () => {
    const track = (token: string) => request(app.getHttpServer()).get(`/api/v1/track/${token}`); // no login: the contact has none

    it("texts the emergency contact a link that shows the ride live, keeps only the link's hash, and expires", async () => {
      const { riderId, driverId, rideId } = await soloRide('E2E SOS');
      await expectCall(200, 'put', '/users/me/emergency-contact', riderId, { name: 'Ayesha Rahman', phone: `+88017${run}99`, relation: 'Sister' });

      const alert = (await expectCall(201, 'post', `/rides/${rideId}/sos`, riderId, { lat: spot.lat, lng: spot.lng })).data;
      expect(alert, 'is Mailpit running? (docker compose up -d)').toMatchObject({
        status: 'SENT', ride_id: rideId, sms: { status: 'SENT' }, emergency: { number: '999', call: 'tel:999' },
      });
      expect(alert.sms.to).not.toContain(`${run}99`); // masked
      const token = String(alert.tracking_url).split('/track/')[1];
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const logged = await one<{ text: string }>(
        `SELECT new_value::text AS text FROM audit_logs WHERE action = 'SOS_SENT' AND user_id = $1 ORDER BY id DESC LIMIT 1`, [riderId],
      );
      expect(logged!.text).toContain('"ride_id"');
      expect(logged!.text).not.toContain(token); // staff read the audit log

      const event = await one<{ tracking_token_hash: string; sms_status: string; email_status: string; user_id: number }>(
        `SELECT tracking_token_hash, sms_status, email_status, user_id FROM sos_events WHERE id = $1`, [alert.id],
      );
      expect(event).toMatchObject({ sms_status: 'SENT', email_status: 'SENT', user_id: riderId });
      expect(event.tracking_token_hash).toBe(createHash('sha256').update(token).digest('hex'));

      const page = await track(token);
      expect(page.status).toBe(200);
      expect(page.headers['cache-control']).toBe('no-store');
      expect(page.body.data).toMatchObject({
        status: 'LIVE', person_first_name: 'E2E', ride: { id: rideId, status: 'ACCEPTED', vehicle_type: 'CAR', person: 'WAITING' },
        position: { source: 'DRIVER_LIVE' }, sos_position: { lat: expect.closeTo(spot.lat, 5), lng: expect.closeTo(spot.lng, 5) },
      });
      const { vehicle_reg_no: plate } = page.body.data.ride;
      expect(plate).toEqual(expect.any(String));

      // The contact opens the link in a browser, and gets a page.
      const inBrowser = (t: string) => track(t).set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8');
      const opened = await inBrowser(token);
      expect(opened.status).toBe(200);
      expect(opened.headers).toMatchObject({
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
        'content-security-policy': expect.stringContaining("default-src 'none'"), vary: expect.stringContaining('Accept'),
      });
      expect(opened.text).toMatch(/^<!doctype html>/);
      for (const text of ['E2E sent an SOS', 'E2E has not been picked up yet', plate, 'href="tel:999"']) expect(opened.text).toContain(text);
      expect(opened.text).not.toContain('+880');
      const unknown = await inBrowser('x'.repeat(43));
      expect(unknown.status).toBe(404);
      expect(unknown.text).toContain('We do not know this link');
      expect(JSON.stringify(page.body)).not.toContain('+880'); // no phone number on the public page
      expect((await track('x'.repeat(43))).status).toBe(404);
      expect((await track('not-a-token')).status).toBe(404);

      // The contact has no seat on the ride; a driver's general SOS gets a link too, without SMS (no contact saved).
      const general = (await expectCall(201, 'post', '/sos', driverId, {})).data;
      expect(general).toMatchObject({ ride_id: null, sms: { status: 'NO_CONTACT', to: null } });
      expect((await track(String(general.tracking_url).split('/track/')[1])).body.data).toMatchObject({ ride: null, position: null, sos_position: null });

      // An SOS of the driver about the ride follows them for as long as they drive it.
      const byDriver = String((await expectCall(201, 'post', `/rides/${rideId}/sos`, driverId, {})).data.tracking_url).split('/track/')[1];
      expect((await track(byDriver)).body.data).toMatchObject({ ride: { person: 'DRIVING' }, position: { source: 'DRIVER_LIVE' } });

      // Staff who open the console later find both, with a phone number to call.
      const officerId = await user('ADMIN', 'E2E SOS Officer');
      const list = (await expectCall(200, 'get', '/sos?limit=50', officerId)).data;
      // Newest first. Other test files send alerts at the same time, so only the order of these two counts.
      const ids = list.map((s: { id: number }) => s.id);
      expect(ids.indexOf(general.id)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(general.id)).toBeLessThan(ids.indexOf(alert.id));
      expect(list.find((s: { id: number }) => s.id === alert.id)).toMatchObject({
        person: { id: riderId, role: 'RIDER', phone: expect.stringMatching(/^\+880/) },
        ride: { id: rideId, status: 'ACCEPTED', driver_id: driverId },
        position: { source: 'DRIVER_LIVE' },
        email_status: 'SENT',
        sms_status: 'SENT',
        sms_to: alert.sms.to,
      });
      expect(JSON.stringify(list)).not.toContain('tracking');
      await expectCall(403, 'get', '/sos', riderId);

      // The driver leaves the ride: the alert still says who it was.
      await expectCall(201, 'post', `/rides/${rideId}/cancel`, driverId);
      const after = (await expectCall(200, 'get', '/sos?limit=50', officerId)).data.find((s: { id: number }) => s.id === alert.id);
      expect(after.ride).toMatchObject({ id: rideId, driver_id: driverId, vehicle_reg_no: expect.any(String) });
      expect(after.ride.status).not.toBe('ACCEPTED');
      expect(after.position.source).toBe('SOS');
      // So does the link: the contact still learns which car and driver to ask about.
      expect((await track(token)).body.data).toMatchObject({
        ride: { person: 'WAITING', vehicle_reg_no: plate, driver_first_name: 'E2E' }, position: { source: 'SOS' },
      });
      expect((await track(byDriver)).body.data).toMatchObject({ ride: { person: 'LEFT' }, position: null });

      // The SOS was 3 hours ago: its 2-hour link has run out.
      await db.query(
        `UPDATE sos_events SET created_at = created_at - interval '3 hours', tracking_expires_at = created_at - interval '1 hour' WHERE id = $1`,
        [alert.id],
      );
      expect((await track(token)).status).toBe(410);
      const ended = await inBrowser(token);
      expect(ended.status).toBe(410);
      expect(ended.text).toContain('This link has ended');
    });

    it('follows the car while the person is in it, and stops when they get out', async () => {
      const { riderId, driverId, rideId } = await soloRide('E2E SOS Onboard');
      const [seat] = (await expectCall(200, 'get', `/rides/${rideId}`, riderId)).data.passengers;
      await expectCall(200, 'post', `/rides/${rideId}/arrive`, driverId);
      await expectCall(200, 'post', `/rides/${rideId}/passengers/${seat.id}/pickup`, driverId, { pin: seat.pickup_pin });
      const alert = (await expectCall(201, 'post', `/rides/${rideId}/sos`, riderId, { lat: spot.lat, lng: spot.lng })).data;
      const token = String(alert.tracking_url).split('/track/')[1];
      expect((await track(token)).body.data).toMatchObject({ ride: { person: 'ON_BOARD' }, position: { source: 'DRIVER_LIVE' } });

      await expectCall(200, 'post', `/rides/${rideId}/passengers/${seat.id}/dropoff`, driverId);
      expect((await track(token)).body.data).toMatchObject({ ride: { person: 'LEFT' }, position: { source: 'SOS' } });
    });
  });

  describe('women-only sharing (R16)', () => {
    /** A Share trip `fromKm` -> `toKm` north of a point `baseKm` north of the spot: each test has its own area. */
    const trip = (baseKm: number, fromKm: number, toKm: number, womenOnly = false) => ({
      origin_lat: spot.lat + (baseKm + fromKm) / 111,
      origin_lng: spot.lng,
      dest_lat: spot.lat + (baseKm + toKm) / 111,
      dest_lng: spot.lng,
      vehicle_type: 'CAR',
      is_shared: true,
      women_only: womenOnly,
      origin: 'E2E',
      destination: 'E2E',
    });
    async function rider(name: string, gender: 'FEMALE' | 'MALE' | null) {
      const id = await user('RIDER', name);
      if (gender) await expectCall(200, 'put', '/users/me/gender', id, { gender });
      return id;
    }
    /** riderId books `body` and a live driver at the pickup accepts it. */
    async function running(name: string, riderId: number, baseKm: number, womenOnly: boolean) {
      const d = await driver(`${name} Driver`, { metresNorth: baseKm * 1000 + 100, live: true });
      const booked = (await expectCall(201, 'post', '/rides', riderId, trip(baseKm, 0, 5, womenOnly))).data;
      await expectCall(200, 'post', `/rides/${booked.id}/accept`, d.id);
      return { driverId: d.id, rideId: booked.id as number, booked };
    }
    const womenOnlyOf = async (rideId: number) =>
      (await one<{ women_only: boolean }>(`SELECT women_only FROM rides WHERE id = $1`, [rideId])).women_only;

    it('only a woman books one, only women join it, and she keeps her answer while on it', async () => {
      const base = 20;
      const w1 = await rider('E2E Women W1', 'FEMALE');
      const w2 = await rider('E2E Women W2', 'FEMALE');
      const m = await rider('E2E Women M', 'MALE');
      const quiet = await rider('E2E Women Quiet', null);
      expect((await expectCall(200, 'get', '/users/me/gender', w1)).data).toEqual({
        gender: 'FEMALE', women_only_sharing: { available: true, eligible: true },
      });
      expect((await expectCall(200, 'get', '/users/me/gender', quiet)).data.gender).toBeNull();
      await expectCall(400, 'put', '/users/me/gender', quiet, { gender: 'X' });
      await expectCall(403, 'put', '/users/me/gender', adminId, { gender: 'FEMALE' });

      await expectCall(403, 'post', '/rides', m, trip(base, 0, 5, true));
      await expectCall(403, 'post', '/rides', quiet, trip(base, 0, 5, true));
      await expectCall(400, 'post', '/rides', w1, { ...trip(base, 0, 5, true), is_shared: false });
      const { driverId, rideId, booked } = await running('E2E Women', w1, base, true);
      expect(booked.women_only).toBe(true);

      const near = (viewer: number) =>
        expectCall(200, 'get', `/route-offers/nearby?lat=${spot.lat + base / 111}&lng=${spot.lng}&radius_km=2`, viewer);
      expect((await near(m)).data.some((o: Body) => o.ride_id === rideId)).toBe(false);
      expect((await near(w2)).data.find((o: Body) => o.ride_id === rideId)).toMatchObject({ women_only: true });

      const join = { ride_id: rideId, pickup_lat: spot.lat + (base + 0.3) / 111, pickup_lng: spot.lng, dropoff_lat: spot.lat + (base + 4) / 111, dropoff_lng: spot.lng };
      const refused = await expectCall(403, 'post', '/join-requests', m, join);
      expect(refused.error.message).toBe('This ride is for women only');
      const asked = (await expectCall(201, 'post', '/join-requests', w2, join)).data;
      await expectCall(201, 'post', `/join-requests/${asked.id}/accept`, driverId);

      // A man waiting nearby is not invited; and the database refuses his seat whatever the path.
      const bookingM = (await expectCall(201, 'post', '/rides', m, trip(base, 0.2, 4))).data.id as number;
      await expectCall(403, 'post', `/rides/${rideId}/invites`, driverId, { waitingRideId: bookingM });
      const stranger = await user('RIDER', 'E2E Women Stranger');
      await expect(
        db.query(
          `INSERT INTO ride_passengers (ride_id, rider_id, seats, pickup_lat, pickup_lng, drop_lat, drop_lng, distance_m,
                                        locked_fare_paisa, ceiling_paisa, pricing_snapshot, pickup_pin)
           SELECT ride_id, $2, 1, pickup_lat, pickup_lng, drop_lat, drop_lng, distance_m,
                  locked_fare_paisa, ceiling_paisa, pricing_snapshot, pickup_pin
             FROM ride_passengers WHERE ride_id = $1 AND rider_id = $3`,
          [rideId, stranger, w2],
        ),
      ).rejects.toThrow('is for women only');

      const kept = await expectCall(409, 'put', '/users/me/gender', w1, { gender: 'MALE' });
      expect(kept.error.message).toContain('women-only ride');
      await expectCall(201, 'post', `/rides/${bookingM}/cancel`, m);
    });

    it('the matcher seats a women-only booking only with women, and nobody else on a women-only ride', async () => {
      const base = 30;
      const mixedRider = await rider('E2E Match Mixed M', 'MALE');
      const mixed = await running('E2E Match Mixed', mixedRider, base, false);
      const w3 = await rider('E2E Match W3', 'FEMALE');
      const bookingW3 = (await expectCall(201, 'post', '/rides', w3, trip(base, 0.3, 4, true))).data.id as number;
      expect(await matcher.matchBooking(bookingW3)).toBeNull(); // the only ride near has a man on it
      await expect(db.query(`UPDATE rides SET women_only = true WHERE id = $1`, [mixed.rideId])).rejects.toThrow('not a woman');

      const w4 = await rider('E2E Match W4 Host', 'FEMALE');
      const womenRide = await running('E2E Match Women', w4, base, false); // only women on it so far, not women-only
      const request = await matchedRequest(bookingW3);
      expect(request.ride_id).toBe(womenRide.rideId);
      await expectCall(201, 'post', `/join-requests/${request.id}/accept`, womenRide.driverId);
      expect(await womenOnlyOf(womenRide.rideId)).toBe(true); // her booking made the ride women-only

      const m5 = await rider('E2E Match M5', 'MALE');
      const bookingM5 = (await expectCall(201, 'post', '/rides', m5, trip(base, 0.3, 4))).data.id as number;
      expect((await matchedRequest(bookingM5)).ride_id).toBe(mixed.rideId); // never the women-only one
      await expectCall(201, 'post', `/rides/${bookingM5}/cancel`, m5);
    });
  });
});
