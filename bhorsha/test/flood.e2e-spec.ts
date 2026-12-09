import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { SMS_PROVIDER, type SmsProvider } from '../src/modules/notify/sms.provider.js';

/**
 * Zone rules and the flood corridor check (S12, FR-FL-2, FR-FL-4). Needs the database and Mailpit like
 * all-endpoints.e2e-spec.ts. The zones sit in Cox's Bazar, far from the Dhaka routes of the other suites,
 * and every zone is removed at the end.
 */
type Body = any;
interface Who {
  id: number;
  token: string;
  phone?: string;
}

const SEED_ADMIN_PHONE = '+8801700000001';
const PASSWORD = 'Bhorsha@123';
const texts: { to: string; text: string }[] = [];
const recordingSms: SmsProvider = { name: 'recording', send: async (to, text) => void texts.push({ to, text }) };
const digits = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const newPhone = () => `+88019${digits(8)}`;

let app: INestApplication<App>;

async function call(method: 'get' | 'post' | 'patch' | 'delete', path: string, who?: Who | null, body?: object) {
  let req = request(app.getHttpServer())[method](`/api/v1${path}`);
  if (who) req = req.set('Authorization', `Bearer ${who.token}`);
  if (method !== 'get') req = req.set('Idempotency-Key', randomUUID());
  const res = body === undefined ? await req : await req.send(body);
  return { status: res.status, body: res.body as Body };
}

async function expectCall(status: number, method: 'get' | 'post' | 'patch' | 'delete', path: string, who?: Who | null, body?: object) {
  const res = await call(method, path, who, body);
  expect(res.status, `${method.toUpperCase()} ${path} -> ${JSON.stringify(res.body)}`).toBe(status);
  return res.body;
}

async function login(phone: string): Promise<Who> {
  const body = await expectCall(200, 'post', '/auth/login', null, { phone, password: PASSWORD });
  return { id: body.data.user.id, token: body.data.accessToken, phone };
}

async function signUpRider(fullName: string): Promise<Who> {
  const phone = newPhone();
  await expectCall(202, 'post', '/auth/otp', null, { phone, purpose: 'SIGN_UP' });
  const otp = /\b(\d{6})\b/.exec(texts.filter((t) => t.to === phone).at(-1)!.text)![1];
  await expectCall(201, 'post', '/auth/register', null, { fullName, phone, password: PASSWORD, role: 'RIDER', otp });
  return login(phone);
}

describe('Zone rules and the flood corridor (S12)', () => {
  let admin: Who;
  let officer: Who;
  let rider: Who;
  const zoneIds: number[] = [];

  // A 2 km east-west route; the flooded spot is on it, 1 km from the pickup.
  const route = { origin_lat: 21.45, origin_lng: 91.96, dest_lat: 21.45, dest_lng: 91.98, distance_km: 2.2 };
  const onRoute = { center_lat: 21.45, center_lng: 91.97, radius_m: 40 };
  const quoteUrl = (type: string, extra = '') =>
    `/rides/quote?vehicle_type=${type}&distance_km=2.2&origin_lat=${route.origin_lat}&origin_lng=${route.origin_lng}` +
    `&dest_lat=${route.dest_lat}&dest_lng=${route.dest_lng}${extra}`;
  const book = (vehicle_type: string) => call('post', '/rides', rider, { ...route, vehicle_type, origin: 'E2E', destination: 'E2E' });

  async function makeZone(body: object, who: Who = admin) {
    const made = await expectCall(201, 'post', '/zone-rules', who, body);
    zoneIds.push(made.data.id);
    return made.data;
  }

  beforeAll(async () => {
    process.env.OTP_SENDS_PER_IP_HOUR = '100000';
    process.env.LOGIN_FAILURES_PER_IP = '100000';
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SMS_PROVIDER)
      .useValue(recordingSms)
      .compile();
    app = moduleFixture.createNestApplication({ logger: ['error'] });
    configureApp(app);
    await app.init();
    admin = await login(SEED_ADMIN_PHONE);
    const phone = newPhone();
    await expectCall(201, 'post', '/users', admin, { fullName: 'E2E S12 Officer', phone, password: PASSWORD, role: 'SUPPORT' });
    officer = await login(phone);
    rider = await signUpRider('E2E S12 Rider');
  });

  afterAll(async () => {
    if (app) {
      await app.get(DataSource).query(
        `UPDATE zone_rules SET removed_at = now(), removed_by = $2 WHERE id = ANY($1) AND removed_at IS NULL`,
        [zoneIds, admin?.id ?? 1],
      );
      await app.close();
    }
  });

  it('without a zone, every vehicle type is offered and BIKE books', async () => {
    const quote = await expectCall(200, 'get', quoteUrl('BIKE'), rider);
    expect(quote.data).toMatchObject({ route_checked: true, vehicle_types_offered: ['BIKE', 'CAR', 'CNG'], blocked: {} });
    await expectCall(201, 'post', '/rides', rider, { ...route, vehicle_type: 'BIKE' });
  });

  it('a quote without a drop-off skips the check; half a drop-off or a drop-off without a pickup is 400', async () => {
    const quote = await expectCall(200, 'get', '/rides/quote?vehicle_type=BIKE&origin_lat=21.45&origin_lng=91.96', rider);
    expect(quote.data).toMatchObject({ route_checked: false, blocked: {} });
    await expectCall(400, 'get', '/rides/quote?dest_lat=21.45', rider);
    await expectCall(400, 'get', '/rides/quote?dest_lat=21.45&dest_lng=91.98', rider);
    await expectCall(400, 'get', '/rides/quote?origin_lat=21.45&origin_lng=91.96&dest_lat=95&dest_lng=91.98', rider);
  });

  it('only Admin and Support manage zone rules; riders and anonymous callers cannot', async () => {
    const body = { kind: 'DEEP_WATER', ...onRoute, reason: 'Rider tries' };
    await expectCall(403, 'post', '/zone-rules', rider, body);
    await expectCall(401, 'post', '/zone-rules', null, body);
    await expectCall(403, 'get', '/zone-rules', rider);
    await expectCall(403, 'get', '/zone-rules/1', rider);
    await expectCall(403, 'patch', '/zone-rules/1', rider, { reason: 'No no' });
    await expectCall(403, 'delete', '/zone-rules/1', rider);
  });

  it('refuses invalid zone rules with 400', async () => {
    const ok = { kind: 'DEEP_WATER', ...onRoute, reason: 'Waterlogged' };
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, kind: 'FLOOD' });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, reason: 'x' });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, center_lat: 123 });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, radius_m: 0 });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, vehicle_types: ['TRUCK'] });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, vehicle_types: [] });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, polygon: [] });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, polygon: [{ lat: 1, lng: 1 }, { lat: 1, lng: 2 }, { lat: 2, lng: 2 }] });
    await expectCall(400, 'post', '/zone-rules', admin, { kind: 'DEEP_WATER', reason: 'Waterlogged' });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, ends_at: '2020-01-01T00:00:00Z' });
    await expectCall(400, 'post', '/zone-rules', admin, { ...ok, unknown: 1 });
    await expectCall(400, 'post', '/zone-rules', admin, { kind: 'DIRECTIVE', ...onRoute, reason: 'Holiday ban' });
    await expectCall(400, 'get', '/zone-rules?active=maybe', admin);
    await expectCall(400, 'get', '/zone-rules?kind=FLOOD', admin);
    await expectCall(404, 'get', '/zone-rules/999999', admin);
  });

  it('a DEEP_WATER zone on the route blocks BIKE with the reason; CAR and CNG stay available', async () => {
    const zone = await makeZone({ kind: 'DEEP_WATER', ...onRoute, reason: 'Chowdhury Para crossing' }, officer);
    expect(zone).toMatchObject({ kind: 'DEEP_WATER', vehicle_types: ['BIKE'], radius_m: 40, active: true, created_by: officer.id });
    expect(new Date(zone.ends_at).getTime() - new Date(zone.starts_at).getTime()).toBe(3 * 3_600_000);

    const quote = await expectCall(200, 'get', quoteUrl('BIKE'), rider);
    expect(quote.data.vehicle_types_offered).toEqual(['CAR', 'CNG']);
    expect(quote.data.blocked.BIKE).toBe('Deep water reported on the route near Chowdhury Para crossing');

    const refused = await book('BIKE');
    expect(refused.status).toBe(422);
    expect(refused.body.error.message).toContain('Chowdhury Para crossing');

    await expectCall(201, 'post', '/rides', rider, { ...route, vehicle_type: 'CAR' });
    await expectCall(201, 'post', '/rides', rider, { ...route, vehicle_type: 'CNG' });
  });

  it('the corridor is 50 m: a route 40 m from the water edge is blocked, 75 m is not', async () => {
    const metersToLat = (m: number) => m / 111_320;
    const pond = await makeZone({ kind: 'DEEP_WATER', center_lat: 21.46, center_lng: 91.96, radius_m: 5, reason: 'Small pond' });
    const quoteAt = (lat: number) =>
      `/rides/quote?vehicle_type=BIKE&distance_km=2&origin_lat=${lat}&origin_lng=91.95&dest_lat=${lat}&dest_lng=91.97`;
    // a line 45 m south of the pond center is 40 m from its edge
    const inside = await expectCall(200, 'get', quoteAt(21.46 - metersToLat(45)), rider);
    expect(inside.data.blocked).toHaveProperty('BIKE');
    // a line 80 m south is 75 m from the edge
    const outside = await expectCall(200, 'get', quoteAt(21.46 - metersToLat(80)), rider);
    expect(outside.data.blocked).toEqual({});
    await expectCall(200, 'delete', `/zone-rules/${pond.id}`, admin);
  });

  it('a polygon zone that the route crosses blocks BIKE', async () => {
    const polygon = [
      { lat: 21.40, lng: 91.90 },
      { lat: 21.40, lng: 91.91 },
      { lat: 21.41, lng: 91.91 },
      { lat: 21.41, lng: 91.90 },
    ];
    const zone = await makeZone({ kind: 'DEEP_WATER', polygon, reason: 'The old underpass' });
    expect(zone.polygon).toHaveLength(4);
    const url = '/rides/quote?vehicle_type=BIKE&distance_km=3&origin_lat=21.405&origin_lng=91.89&dest_lat=21.405&dest_lng=91.92';
    expect((await expectCall(200, 'get', url, rider)).data.blocked.BIKE).toContain('The old underpass');
    await expectCall(200, 'delete', `/zone-rules/${zone.id}`, admin);
  });

  it('the public active list shows the zone for the map, without staff details', async () => {
    const active = await expectCall(200, 'get', '/zone-rules/active', null);
    const zone = active.data.find((z: Body) => z.id === zoneIds[0]);
    expect(zone).toMatchObject({
      kind: 'DEEP_WATER',
      vehicle_types: ['BIKE'],
      area: { kind: 'circle', center: { lat: 21.45, lng: 91.97 }, radiusM: 40 },
      reason: 'Chowdhury Para crossing',
    });
    expect(zone).not.toHaveProperty('created_by');
    expect(JSON.stringify(active)).not.toContain('E2E S12 Officer');
  });

  it('staff list and filter zone rules, and read one', async () => {
    const live = await expectCall(200, 'get', '/zone-rules?active=true&kind=DEEP_WATER&limit=50', officer);
    expect(live.data.map((z: Body) => z.id)).toContain(zoneIds[0]);
    expect(live.meta.total).toBeGreaterThanOrEqual(1);
    const directives = await expectCall(200, 'get', '/zone-rules?kind=DIRECTIVE&limit=50', officer);
    expect(directives.data.map((z: Body) => z.id)).not.toContain(zoneIds[0]);
    const one = await expectCall(200, 'get', `/zone-rules/${zoneIds[0]}`, officer);
    expect(one.data.reason).toBe('Chowdhury Para crossing');
  });

  it('an expired zone no longer blocks, and falls out of the active lists', async () => {
    const zone = await makeZone({ kind: 'DEEP_WATER', center_lat: 21.5, center_lng: 91.5, radius_m: 30, reason: 'Gone by now' });
    const url = '/rides/quote?vehicle_type=BIKE&distance_km=2&origin_lat=21.5&origin_lng=91.49&dest_lat=21.5&dest_lng=91.51';
    expect((await expectCall(200, 'get', url, rider)).data.blocked).toHaveProperty('BIKE');
    await app.get(DataSource).query(
      `UPDATE zone_rules SET starts_at = now() - interval '4 hours', ends_at = now() - interval '1 hour' WHERE id = $1`,
      [zone.id],
    );
    expect((await expectCall(200, 'get', url, rider)).data.blocked).toEqual({});
    const active = await expectCall(200, 'get', '/zone-rules/active', null);
    expect(active.data.map((z: Body) => z.id)).not.toContain(zone.id);
    const lapsed = await expectCall(200, 'get', '/zone-rules?active=false&limit=50', admin);
    expect(lapsed.data.map((z: Body) => z.id)).toContain(zone.id);
  });

  it('a DIRECTIVE bans the vehicle type it names over the zone, with its own reason', async () => {
    const ends_at = new Date(Date.now() + 2 * 3_600_000).toISOString();
    await makeZone({
      kind: 'DIRECTIVE',
      vehicle_types: ['BIKE', 'CNG'],
      center_lat: 21.6,
      center_lng: 91.6,
      radius_m: 500,
      ends_at,
      reason: 'No motorcycles or CNGs during the holiday',
    });
    const url = (type: string) =>
      `/rides/quote?vehicle_type=${type}&distance_km=3&origin_lat=21.6&origin_lng=91.59&dest_lat=21.6&dest_lng=91.61`;
    const quote = await expectCall(200, 'get', url('CAR'), rider);
    expect(quote.data.vehicle_types_offered).toEqual(['CAR']);
    expect(quote.data.blocked.BIKE).toBe('No motorcycles or CNGs during the holiday');
    const refused = await call('post', '/rides', rider, {
      origin_lat: 21.6, origin_lng: 91.59, dest_lat: 21.6, dest_lng: 91.61, vehicle_type: 'CNG',
    });
    expect(refused.status).toBe(422);
    // a route that goes around the zone is not affected
    const around = await expectCall(200, 'get', '/rides/quote?vehicle_type=BIKE&distance_km=3&origin_lat=21.7&origin_lng=91.59&dest_lat=21.7&dest_lng=91.61', rider);
    expect(around.data.blocked).toEqual({});
  });

  it('PATCH changes the window, vehicle types and reason; the kind and area are fixed', async () => {
    const zone = await makeZone({ kind: 'DEEP_WATER', center_lat: 21.8, center_lng: 91.8, radius_m: 30, reason: 'First reason' });
    const ends_at = new Date(Date.now() + 8 * 3_600_000).toISOString();
    const patched = await expectCall(200, 'patch', `/zone-rules/${zone.id}`, officer, {
      reason: 'Second reason',
      vehicle_types: ['BIKE', 'CNG'],
      ends_at,
    });
    expect(patched.data).toMatchObject({ reason: 'Second reason', vehicle_types: ['BIKE', 'CNG'], kind: 'DEEP_WATER' });
    expect(new Date(patched.data.ends_at).toISOString()).toBe(ends_at);
    await expectCall(400, 'patch', `/zone-rules/${zone.id}`, admin, {});
    await expectCall(400, 'patch', `/zone-rules/${zone.id}`, admin, { kind: 'DIRECTIVE' });
    await expectCall(400, 'patch', `/zone-rules/${zone.id}`, admin, { center_lat: 1 });
    await expectCall(400, 'patch', `/zone-rules/${zone.id}`, admin, { ends_at: '2020-01-01T00:00:00Z' });
    await expectCall(400, 'patch', `/zone-rules/${zone.id}`, admin, { vehicle_types: ['TRUCK'] });
    await expectCall(404, 'patch', '/zone-rules/999999', admin, { reason: 'Nope nope' });
  });

  it('removing the zone brings BIKE back, keeps the record, and cannot be repeated or edited', async () => {
    const zoneId = zoneIds[0];
    const removed = await expectCall(200, 'delete', `/zone-rules/${zoneId}`, officer);
    expect(removed.data).toMatchObject({ id: zoneId, active: false, removed_by: officer.id });
    expect(removed.data.removed_at).toBeTruthy();

    const quote = await expectCall(200, 'get', quoteUrl('BIKE'), rider);
    expect(quote.data).toMatchObject({ vehicle_types_offered: ['BIKE', 'CAR', 'CNG'], blocked: {} });
    await expectCall(201, 'post', '/rides', rider, { ...route, vehicle_type: 'BIKE' });

    const kept = await expectCall(200, 'get', `/zone-rules/${zoneId}`, admin);
    expect(kept.data.removed_at).toBeTruthy();
    expect((await expectCall(200, 'get', '/zone-rules/active', null)).data.map((z: Body) => z.id)).not.toContain(zoneId);
    await expectCall(409, 'delete', `/zone-rules/${zoneId}`, admin);
    await expectCall(409, 'patch', `/zone-rules/${zoneId}`, admin, { reason: 'Back again' });
  });
});
