import type { INestApplication } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { RateLimiter } from '../src/common/rate-limit/rate-limiter.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from '../src/modules/ledger/providers/payment-provider.js';
import { SMS_PROVIDER, type SmsProvider } from '../src/modules/notify/sms.provider.js';
import { AuditLogsService } from '../src/modules/audit/audit-logs.service.js';
import { RequestLogsService } from '../src/modules/audit/request-logs.service.js';
import { DriverHeartbeatService } from '../src/modules/fleet/driver-heartbeat.service.js';

/**
 * The core endpoints, called the way a client calls them (real login
 * tokens, the /api/v1 prefix, validation and the response envelope), as one story:
 * accounts -> driver setup -> a solo ride -> a shared ride -> the ledger ->
 * payments (fake provider) -> support cases -> the driver heartbeat.
 * Each `it` is named after the endpoint it checks: its normal answer first, then
 * the main refusals (401, 403, 404, 409, 400).
 *
 * Needs the database and Mailpit (`docker compose up -d`). Only the seed admin
 * (+8801700000001 / Bhorsha@123) has to exist: every other account, vehicle, ride
 * and case is created here with random phone and registration numbers, so the
 * suite can run again on the same database. Texts (sign-up and reset codes) go to a
 * recording SMS provider, where the tests read the codes. It adds rows on every run, so prefer
 * a throwaway database (doc/API-TESTING.md shows how).
 */

// Before the imports run: ConfigModule reads the environment when AppModule is imported. The checkout
// goes back to the return page of the app the payment was started in.
vi.hoisted(() => {
  process.env.PAYMENT_RETURN_URL = 'http://localhost:3001/payments/return';
  process.env.DRIVER_PAYMENT_RETURN_URL = 'http://localhost:3003/payments/return';
});

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
interface Who {
  id: number;
  token: string;
  phone?: string;
  refreshToken?: string;
}
interface Point {
  lat: number;
  lng: number;
}
// Response bodies are checked field by field; `any` keeps those checks short.
type Body = any;

const SEED_ADMIN_PHONE = '+8801700000001';
const PASSWORD = 'Bhorsha@123';
/** Made up for this run: the web app's server would share it with the API. */
const GATEWAY_SECRET = randomUUID();

let app: INestApplication<App>;

/** Every text the API sent: the recording SMS provider stands in for the gateway. */
const texts: { to: string; text: string }[] = [];
const recordingSms: SmsProvider = {
  name: 'recording',
  send: async (to, text) => {
    texts.push({ to, text });
  },
};

/** The code in the last text sent to the phone. */
function lastCode(phone: string): string {
  const text = texts.filter((t) => t.to === phone).at(-1)?.text ?? '';
  const code = /\b(\d{6})\b/.exec(text)?.[1];
  expect(code, `no code was texted to ${phone}`).toBeDefined();
  return code!;
}

const digits = (n: number) =>
  Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const newPhone = () => `+88019${digits(8)}`;
const masked = (phone: string) => `${phone.slice(0, 5)}•••••${phone.slice(-4)}`;
const newRegNo = () => `DHAKA METRO-GA ${digits(2)}-${digits(4)}`;

/**
 * Sends one request; `who` null means no token. Returns the status, the parsed body and the
 * headers. Booking, accept, join and payment need an Idempotency-Key (README §8): every write
 * gets a new one, unless the test passes its own to check replays.
 */
async function call(
  method: Method,
  path: string,
  who?: Who | null,
  body?: object,
  headers: Record<string, string> = {},
) {
  let req = request(app.getHttpServer())[method](`/api/v1${path}`);
  if (who) {
    req = req.set('Authorization', `Bearer ${who.token}`);
  }
  if (method !== 'get' && !('Idempotency-Key' in headers)) {
    req = req.set('Idempotency-Key', randomUUID());
  }
  for (const [name, value] of Object.entries(headers)) {
    req = req.set(name, value);
  }
  const res = body === undefined ? await req : await req.send(body);
  return { status: res.status, body: res.body as Body, headers: res.headers };
}

/** Calls and checks the status; on a mismatch the message shows the response body. */
async function expectCall(
  status: number,
  method: Method,
  path: string,
  who?: Who | null,
  body?: object,
  headers: Record<string, string> = {},
): Promise<Body> {
  const res = await call(method, path, who, body, headers);
  expect(res.status, `${method.toUpperCase()} ${path} -> ${JSON.stringify(res.body)}`).toBe(status);
  return res.body;
}

async function login(phone: string, password = PASSWORD): Promise<Who> {
  const body = await expectCall(200, 'post', '/auth/login', null, { phone, password });
  return { id: body.data.user.id, token: body.data.accessToken, phone, refreshToken: body.data.refreshToken };
}

/** Asks for a code (POST /auth/otp) and returns the code that was texted. */
async function otpFor(phone: string, purpose: 'SIGN_UP' | 'PASSWORD_RESET' = 'SIGN_UP'): Promise<string> {
  await expectCall(202, 'post', '/auth/otp', null, { phone, purpose });
  return lastCode(phone);
}

/** Registers a rider or driver through the API (with the texted code) and logs them in. */
async function signUp(role: 'RIDER' | 'DRIVER', fullName: string): Promise<Who> {
  const phone = newPhone();
  await expectCall(201, 'post', '/auth/register', null, {
    fullName,
    phone,
    password: PASSWORD,
    role,
    otp: await otpFor(phone),
    ...(role === 'DRIVER' ? { licenceNo: `E2E-${digits(10)}` } : {}),
  });
  return login(phone);
}

/** A code was texted to the phone less than a minute ago: as if it were older (one a minute). */
async function pastResendWait(phone: string): Promise<void> {
  await app
    .get(DataSource)
    .query(`UPDATE otp_codes SET created_at = created_at - interval '2 minutes' WHERE phone = $1`, [phone]);
}

/** What the audit log saved (new_value) each time this user did this, oldest first. */
async function auditOf(userId: number, action: string): Promise<unknown[]> {
  const rows: { newValue: unknown }[] = await app
    .get(DataSource)
    .query('SELECT new_value AS "newValue" FROM audit_logs WHERE user_id = $1 AND action = $2 ORDER BY id', [userId, action]);
  return rows.map((row) => row.newValue);
}

/**
 * The doc/databaseSQL.md fare formula, in paisa, from a fare rule as GET /fare-rules shows it (Tk).
 * `minutes` is the predicted trip time (a quote's predicted_minutes). Surge is off (the default).
 */
function expectedFare(rule: Body, distanceM: number, minutes: number) {
  const paisa = (tk: number) => Math.round(tk * 100);
  const extraM = Math.max(distanceM - rule.baseDistanceM, 0);
  const solo =
    paisa(rule.baseTk) + Math.round((paisa(rule.perKmTk) * extraM) / 1000) + Math.round(paisa(rule.perMinTk) * minutes);
  const ceiling = paisa(rule.ceilingBaseTk) + Math.round((paisa(rule.ceilingPerKmTk) * extraM) / 1000);
  const locked = Math.min(solo, ceiling);
  const shared = Math.round((locked * (10000 - Math.round(rule.shareDiscountPercent * 100))) / 10000);
  return { solo: locked / 100, shared: Math.min(shared, ceiling) / 100, ceiling: ceiling / 100 };
}

describe('Core endpoints (e2e)', { timeout: 30_000 }, () => {
  // A random spot in central Dhaka, so earlier runs' rides and offers are not "nearby".
  const spot: Point = { lat: 23.74 + Math.random() * 0.08, lng: 90.37 + Math.random() * 0.06 };
  const near = (dLat: number, dLng: number): Point => ({ lat: spot.lat + dLat, lng: spot.lng + dLng });
  const farAway: Point = near(-0.045, -0.035); // about 6 km from the spot

  let admin: Who;
  let officerA: Who; // issues the strike
  let officerB: Who; // decides the appeal
  let riderA: Who;
  let riderB: Who;
  let riderC: Who;
  let driver: Who; // the main driver, verified
  let otherDriver: Who; // verified, used for "someone else's" checks
  let pendingDriver: Who; // never verified
  let staffToDeactivate: Who;
  let fareRules: Body[] = [];

  let carId: number;
  let carRegNo: string;
  let bikeId: number;
  let soloRideId: number;
  let soloSeat: Body;
  let offerId: number;
  let sharedRideId: number;
  let requestOfB: number;
  let requestOfA: number;
  let waitingRideOfC: number;
  let caseId: number;
  let strikeId: number;
  let appealId: number;

  beforeAll(async () => {
    // Join requests must outlive the test steps; the 12 s default is for real riders.
    process.env.RIDER_REQUEST_TTL_SECONDS = '600';
    // Drivers send their location once, early; keep them online for the whole run.
    process.env.DRIVER_OFFLINE_AFTER_SECONDS = '600';
    // Every request comes from this machine: the per-network limits are for the real world.
    process.env.OTP_SENDS_PER_IP_HOUR = '100000';
    process.env.LOGIN_FAILURES_PER_IP = '100000';
    process.env.WEB_GATEWAY_SECRET = GATEWAY_SECRET;
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SMS_PROVIDER)
      .useValue(recordingSms)
      .compile();
    app = moduleFixture.createNestApplication({ logger: ['error'] });
    configureApp(app);
    await app.init();
    admin = await login(SEED_ADMIN_PHONE);
  }, 60_000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  // ------------------------------------------------------------------------------------------
  describe('Accounts and admin (18 endpoints)', () => {
    it('POST /auth/otp: texts a 6-digit code; one a minute per phone; never tells who has an account', async () => {
      const phone = newPhone();
      const sent = await expectCall(202, 'post', '/auth/otp', null, { phone, purpose: 'SIGN_UP' });
      expect(sent.data).toEqual({ sentTo: masked(phone), expiresInSeconds: 300, resendAfterSeconds: 60 });
      expect(lastCode(phone)).toMatch(/^\d{6}$/);

      const again = await call('post', '/auth/otp', null, { phone, purpose: 'SIGN_UP' });
      expect(again.status).toBe(429);
      expect(again.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(Number(again.headers['retry-after'])).toBe(again.body.error.details.retryAfterSeconds);

      // Requests at the same moment count against each other: at most one gets through.
      const burstPhone = newPhone();
      const burst = await Promise.all(
        Array.from({ length: 6 }, () => call('post', '/auth/otp', null, { phone: burstPhone, purpose: 'SIGN_UP' })),
      );
      expect(burst.filter((r) => r.status === 202).length).toBeLessThanOrEqual(1);
      expect(burst.every((r) => r.status === 202 || r.status === 429)).toBe(true);
      expect(texts.filter((t) => t.to === burstPhone).length).toBeLessThanOrEqual(1);

      // A reset for a phone with no account answers the same, but nothing is texted.
      const nobody = newPhone();
      const reset = await expectCall(202, 'post', '/auth/otp', null, { phone: nobody, purpose: 'PASSWORD_RESET' });
      expect(reset.data).toEqual({ ...sent.data, sentTo: masked(nobody) });
      expect(texts.some((t) => t.to === nobody)).toBe(false);

      // Sign-up with a phone that has an account answers the same; its owner gets a note, no code.
      const existing = await signUp('RIDER', 'E2E Existing Rider');
      await pastResendWait(existing.phone!);
      const taken = await expectCall(202, 'post', '/auth/otp', null, { phone: existing.phone, purpose: 'SIGN_UP' });
      expect(taken.data).toEqual({ ...sent.data, sentTo: masked(existing.phone!) });
      const note = texts.filter((t) => t.to === existing.phone).at(-1)!.text;
      expect(note).toContain('already has a Bhorsha account');
      expect(note).not.toMatch(/\d{6}/);

      await expectCall(400, 'post', '/auth/otp', null, { phone: newPhone(), purpose: 'LOGIN' });
      await expectCall(400, 'post', '/auth/otp', null, { phone: '01712345678', purpose: 'SIGN_UP' });
    });

    it('POST /auth/register: riders and drivers sign up with the texted code; bad sign-ups are refused', async () => {
      const phone = newPhone();
      const code = await otpFor(phone);
      const wrongCode = code === '000000' ? '000001' : '000000';
      const wrong = await expectCall(400, 'post', '/auth/register', null, {
        fullName: 'E2E Rider A', phone, password: PASSWORD, role: 'RIDER', otp: wrongCode,
      });
      expect(wrong.error).toMatchObject({ code: 'OTP_INVALID', details: { triesLeft: 4 } });
      const email = `e2e.${digits(8)}@example.com`;
      const rider = await expectCall(201, 'post', '/auth/register', null, {
        fullName: 'E2E Rider A',
        phone,
        email,
        password: PASSWORD,
        role: 'RIDER',
        otp: code,
      });
      expect(rider.data).toMatchObject({ role: 'RIDER', isActive: true, driverProfile: null });
      expect(rider.data).not.toHaveProperty('passwordHash');
      riderA = await login(phone);

      const driverPhone = newPhone();
      const driverCode = await otpFor(driverPhone);
      const licenceNo = `E2E-${digits(10)}`;
      // A refused sign-up (here Rider A's email) rolls back the use of the code: it works again.
      const taken = await expectCall(409, 'post', '/auth/register', null, {
        fullName: 'E2E Driver', phone: driverPhone, email, password: PASSWORD, role: 'DRIVER', licenceNo, otp: driverCode,
      });
      expect(taken.error.message).toBe('Email already registered');
      const created = await expectCall(201, 'post', '/auth/register', null, {
        fullName: 'E2E Driver',
        phone: driverPhone,
        password: PASSWORD,
        role: 'DRIVER',
        licenceNo,
        otp: driverCode,
      });
      expect(created.data.driverProfile).toMatchObject({ verification: 'PENDING', status: 'OFFLINE' });
      driver = await login(driverPhone);

      riderB = await signUp('RIDER', 'E2E Rider B');
      riderC = await signUp('RIDER', 'E2E Rider C');
      otherDriver = await signUp('DRIVER', 'E2E Other Driver');
      pendingDriver = await signUp('DRIVER', 'E2E Pending Driver');

      // A taken phone: its used code no longer works (and no new code is texted to it).
      await expectCall(400, 'post', '/auth/register', null, {
        fullName: 'Same phone', phone, password: PASSWORD, role: 'RIDER', otp: code,
      });
      await expectCall(400, 'post', '/auth/register', null, {
        fullName: 'No licence', phone: newPhone(), password: PASSWORD, role: 'DRIVER', otp: '123456',
      });
      await expectCall(400, 'post', '/auth/register', null, {
        fullName: 'Not allowed', phone: newPhone(), password: PASSWORD, role: 'ADMIN', otp: '123456',
      });
      await expectCall(400, 'post', '/auth/register', null, {
        fullName: 'Bad phone', phone: '01712345678', password: PASSWORD, role: 'RIDER', otp: '123456',
      });
      await expectCall(400, 'post', '/auth/register', null, {
        fullName: 'No code', phone: newPhone(), password: PASSWORD, role: 'RIDER',
      });
      await expectCall(400, 'post', '/auth/register', null, {
        fullName: 'Never sent', phone: newPhone(), password: PASSWORD, role: 'RIDER', otp: '123456',
      });
    });

    it('POST /auth/login: a token for the right password, 401 otherwise', async () => {
      const body = await expectCall(200, 'post', '/auth/login', null, {
        phone: SEED_ADMIN_PHONE,
        password: PASSWORD,
      });
      expect(body.data).toMatchObject({ tokenType: 'Bearer', expiresIn: '15m', user: { role: 'ADMIN' } });
      expect(typeof body.data.accessToken).toBe('string');
      expect(body.data.refreshToken).toMatch(/^[\w-]{43}$/);
      await expectCall(401, 'post', '/auth/login', null, { phone: SEED_ADMIN_PHONE, password: 'wrong-password' });
      await expectCall(401, 'post', '/auth/login', null, { phone: newPhone(), password: PASSWORD });
      await expectCall(400, 'post', '/auth/login', null, { phone: 'not-a-phone', password: PASSWORD });
    });

    it('POST /auth/login: 5 wrong passwords in 15 minutes make the phone wait (429, Retry-After)', async () => {
      const me = await signUp('RIDER', 'E2E Locked Rider');
      for (let i = 0; i < 5; i += 1) {
        await expectCall(401, 'post', '/auth/login', null, { phone: me.phone, password: 'wrong-password' });
      }
      const locked = await call('post', '/auth/login', null, { phone: me.phone, password: PASSWORD });
      expect(locked.status).toBe(429);
      expect(locked.body.error).toMatchObject({ code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: expect.any(Number) } });
      expect(locked.body.error.message).toContain('reset your password');
      expect(Number(locked.headers['retry-after'])).toBe(locked.body.error.details.retryAfterSeconds);
      // Other phones are not affected.
      await login(SEED_ADMIN_PHONE);
    });

    it('POST /auth/login: wrong passwords sent at the same moment count against each other', async () => {
      const me = await signUp('RIDER', 'E2E Burst Rider');
      const burst = await Promise.all(
        Array.from({ length: 12 }, () => call('post', '/auth/login', null, { phone: me.phone, password: 'wrong-password' })),
      );
      const statuses = burst.map((r) => r.status);
      expect(statuses.every((s) => s === 401 || s === 429)).toBe(true);
      // At most 5 reach the password check (fewer when they all counted each other first: a
      // refused try is taken back).
      let wrong = statuses.filter((s) => s === 401).length;
      expect(wrong).toBeLessThanOrEqual(5);
      // Then one at a time: the phone takes exactly 5 wrong passwords in all before it must wait.
      for (let i = 0; i < 6; i += 1) {
        const next = await call('post', '/auth/login', null, { phone: me.phone, password: 'wrong-password' });
        if (next.status === 429) {
          break;
        }
        expect(next.status).toBe(401);
        wrong += 1;
      }
      expect(wrong).toBe(5);
      expect((await call('post', '/auth/login', null, { phone: me.phone, password: PASSWORD })).status).toBe(429);
    });

    it('one device per driver: logging in on a new device logs the old one out; riders keep both', async () => {
      const first = await signUp('DRIVER', 'E2E One Device Driver');
      const second = await expectCall(200, 'post', '/auth/login', null, {
        phone: first.phone, password: PASSWORD, deviceId: 'e2e-device-2', deviceName: 'E2E second phone',
      });
      const old = await expectCall(401, 'get', '/users/me/emergency-contact', first);
      expect(old.error.message).toBe('Logged out: your account was logged in on another device');
      await expectCall(401, 'post', '/auth/refresh', null, { refreshToken: first.refreshToken });
      await expectCall(200, 'get', '/users/me/emergency-contact', { id: first.id, token: second.data.accessToken });

      const riderPhone = riderA.phone!;
      const otherDevice = await login(riderPhone);
      await expectCall(200, 'get', '/users/me/emergency-contact', riderA);
      await expectCall(200, 'get', '/users/me/emergency-contact', otherDevice);
    });

    it('POST /auth/refresh: a new pair; a retry of a lost answer works; a replay logs that device out', async () => {
      const me = await signUp('RIDER', 'E2E Refresh Rider');
      const lost = await expectCall(200, 'post', '/auth/refresh', null, { refreshToken: me.refreshToken });
      expect(lost.data).toMatchObject({ tokenType: 'Bearer', expiresIn: '15m', userId: me.id });
      expect(lost.data.refreshToken).not.toBe(me.refreshToken);

      // That answer never reached the app, which sends the same token again within 30 seconds.
      const retried = await expectCall(200, 'post', '/auth/refresh', null, { refreshToken: me.refreshToken });
      expect(retried.data.refreshToken).not.toBe(lost.data.refreshToken);
      const renewed = await expectCall(200, 'post', '/auth/refresh', null, { refreshToken: retried.data.refreshToken });
      const next: Who = { id: me.id, token: renewed.data.accessToken };
      await expectCall(200, 'get', '/users/me/emergency-contact', next);

      // The first token again, after its successor was used: someone else has a copy, so the
      // session ends for both.
      const reused = await expectCall(401, 'post', '/auth/refresh', null, { refreshToken: me.refreshToken });
      expect(reused.error.message).toBe('Logged out: this login was used from two places; log in again');
      await expectCall(401, 'get', '/users/me/emergency-contact', next);
      await expectCall(401, 'post', '/auth/refresh', null, { refreshToken: renewed.data.refreshToken });
      await expectCall(401, 'post', '/auth/refresh', null, { refreshToken: 'x'.repeat(43) });
      await expectCall(400, 'post', '/auth/refresh', null, {});
    });

    it('POST /auth/logout: logs this device out; its tokens stop working', async () => {
      const me = await signUp('RIDER', 'E2E Logout Rider');
      const otherDevice = await login(me.phone!);
      const out = await expectCall(200, 'post', '/auth/logout', me);
      expect(out.data).toEqual({ message: 'Logged out' });
      const after = await expectCall(401, 'get', '/users/me/emergency-contact', me);
      expect(after.error.message).toBe('Logged out: log in again');
      await expectCall(401, 'post', '/auth/refresh', null, { refreshToken: me.refreshToken });
      await expectCall(200, 'get', '/users/me/emergency-contact', otherDevice);
      await expectCall(401, 'post', '/auth/logout', null);
      expect(await auditOf(me.id, 'LOGGED_OUT')).toHaveLength(1);
    });

    it('POST /auth/password/reset: the texted code sets a new password and logs every device out', async () => {
      const me = await signUp('RIDER', 'E2E Forgetful Rider');
      for (let i = 0; i < 5; i += 1) {
        await expectCall(401, 'post', '/auth/login', null, { phone: me.phone, password: 'wrong-password' });
      }
      await pastResendWait(me.phone!);
      const code = await otpFor(me.phone!, 'PASSWORD_RESET');
      const newPassword = 'N3w-Bhorsha@123';
      const wrong = await expectCall(400, 'post', '/auth/password/reset', null, {
        phone: me.phone, otp: code === '000000' ? '000001' : '000000', newPassword,
      });
      expect(wrong.error).toMatchObject({ code: 'OTP_INVALID', details: { triesLeft: 4 } });
      await expectCall(400, 'post', '/auth/password/reset', null, { phone: me.phone, otp: code, newPassword: 'short' });

      const done = await expectCall(200, 'post', '/auth/password/reset', null, { phone: me.phone, otp: code, newPassword });
      expect(done.data.message).toContain('Every device was logged out');
      const old = await expectCall(401, 'get', '/users/me/emergency-contact', me);
      expect(old.error.message).toBe('Logged out: the password was changed');
      // The code works once; the old password is gone; the lock from the wrong passwords is lifted.
      await expectCall(400, 'post', '/auth/password/reset', null, { phone: me.phone, otp: code, newPassword: 'Another-Pass@1' });
      await expectCall(401, 'post', '/auth/login', null, { phone: me.phone, password: PASSWORD });
      await login(me.phone!, newPassword);
      const [audit] = await app.get(DataSource).query(
        `SELECT user_id AS "userId", entity_id AS "entityId", new_value AS "newValue"
           FROM audit_logs WHERE action = 'PASSWORD_RESET' AND user_id = $1`,
        [me.id],
      );
      expect(audit).toEqual({ userId: me.id, entityId: String(me.id), newValue: { devicesLoggedOut: 1 } });
    });

    it('GET, PUT and DELETE /users/me/emergency-contact: the person an SOS alerts', async () => {
      const none = await expectCall(200, 'get', '/users/me/emergency-contact', riderA);
      expect(none.data).toBeNull();
      const contactPhone = newPhone();
      const saved = await expectCall(200, 'put', '/users/me/emergency-contact', riderA, {
        name: '  Ayesha Rahman ', phone: contactPhone, relation: 'Sister',
      });
      expect(saved.data).toEqual({ name: 'Ayesha Rahman', phone: contactPhone, relation: 'Sister' });
      expect((await expectCall(200, 'get', '/users/me/emergency-contact', riderA)).data).toEqual(saved.data);

      const own = await expectCall(400, 'put', '/users/me/emergency-contact', riderA, { name: 'Myself', phone: riderA.phone });
      expect(own.error.message).toBe('Your emergency contact must be someone else: not your own phone');
      await expectCall(400, 'put', '/users/me/emergency-contact', riderA, { name: 'A', phone: contactPhone });
      await expectCall(400, 'put', '/users/me/emergency-contact', riderA, { name: 'Bad Phone', phone: '01812345678' });
      await expectCall(401, 'get', '/users/me/emergency-contact', null);
      // Kept out of the profile every other endpoint returns.
      const profile = await expectCall(200, 'get', `/users/${riderA.id}`, admin);
      expect(JSON.stringify(profile.data)).not.toContain(contactPhone);

      expect((await expectCall(200, 'delete', '/users/me/emergency-contact', riderA)).data).toEqual({ removed: true });
      expect((await expectCall(200, 'delete', '/users/me/emergency-contact', riderA)).data).toEqual({ removed: false });
      await expectCall(200, 'put', '/users/me/emergency-contact', riderA, { name: 'Ayesha Rahman', phone: contactPhone });

      // The audit log says that it changed, never whose name and phone it is.
      const saves = await auditOf(riderA.id, 'EMERGENCY_CONTACT_SAVED');
      expect(saves).toEqual([null, null]);
      expect(await auditOf(riderA.id, 'EMERGENCY_CONTACT_REMOVED')).toEqual([{ removed: true }, { removed: false }]);
    });

    it('POST /users: an admin creates Support Officer accounts', async () => {
      const makeOfficer = async (fullName: string) => {
        const phone = newPhone();
        const body = await expectCall(201, 'post', '/users', admin, {
          fullName, phone, password: PASSWORD, role: 'SUPPORT',
        });
        expect(body.data.role).toBe('SUPPORT');
        return login(phone);
      };
      officerA = await makeOfficer('E2E Officer A');
      officerB = await makeOfficer('E2E Officer B');
      staffToDeactivate = await makeOfficer('E2E Officer To Deactivate');

      await expectCall(400, 'post', '/users', admin, {
        fullName: 'Rider', phone: newPhone(), password: PASSWORD, role: 'RIDER',
      });
      await expectCall(403, 'post', '/users', officerA, {
        fullName: 'X', phone: newPhone(), password: PASSWORD, role: 'SUPPORT',
      });
      await expectCall(401, 'post', '/users', null, {
        fullName: 'X', phone: newPhone(), password: PASSWORD, role: 'SUPPORT',
      });
    });

    it('GET /users: admin-only list with paging and filters', async () => {
      const page = await expectCall(200, 'get', '/users?page=1&limit=5', admin);
      expect(page.data).toHaveLength(5);
      expect(page.meta).toMatchObject({ page: 1, limit: 5 });
      const drivers = await expectCall(200, 'get', '/users?role=DRIVER&status=ACTIVE&limit=50', admin);
      expect(drivers.data.length).toBeGreaterThan(0);
      expect(drivers.data.every((u: Body) => u.role === 'DRIVER' && u.isActive)).toBe(true);
      await expectCall(403, 'get', '/users', riderA);
      await expectCall(401, 'get', '/users');
      await expectCall(400, 'get', '/users?limit=500', admin);
    });

    it('GET /users/:id: one user for the admin', async () => {
      const body = await expectCall(200, 'get', `/users/${riderA.id}`, admin);
      expect(body.data).toMatchObject({ id: riderA.id, fullName: 'E2E Rider A' });
      await expectCall(404, 'get', '/users/999999', admin);
      await expectCall(400, 'get', '/users/abc', admin);
      await expectCall(400, 'get', '/users/99999999999', admin); // above the integer range: 400, not 500
      await expectCall(403, 'get', `/users/${riderA.id}`, riderA);
    });

    it('PATCH /users/:id: owners edit their profile; role and status are admin-only', async () => {
      const renamed = await expectCall(200, 'patch', `/users/${riderA.id}`, riderA, { fullName: 'E2E Rider A2' });
      expect(renamed.data.fullName).toBe('E2E Rider A2');
      await expectCall(403, 'patch', `/users/${riderB.id}`, riderA, { fullName: 'Not mine' });
      await expectCall(403, 'patch', `/users/${riderA.id}`, riderA, { role: 'ADMIN' });
      await expectCall(400, 'patch', `/users/${riderA.id}`, riderA, {});

      const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const suspended = await expectCall(200, 'patch', `/users/${riderB.id}`, admin, { suspendedUntil: until });
      expect(suspended.data.suspendedUntil).not.toBeNull();
      const lifted = await expectCall(200, 'patch', `/users/${riderB.id}`, admin, { suspendedUntil: null });
      expect(lifted.data.suspendedUntil).toBeNull();
    });

    it('DELETE /users/:id: deactivates (never deletes); the account stops working at once', async () => {
      await expectCall(204, 'delete', `/users/${staffToDeactivate.id}`, admin);
      await expectCall(401, 'get', '/cases', staffToDeactivate); // its old token no longer works
      await expectCall(403, 'delete', `/users/${admin.id}`, admin);
      await expectCall(404, 'delete', '/users/999999', admin);
      await expectCall(403, 'delete', `/users/${riderB.id}`, riderA);
      const body = await expectCall(200, 'get', `/users/${staffToDeactivate.id}`, admin);
      expect(body.data.isActive).toBe(false);
    });

    it('GET /drivers: the admin review queue', async () => {
      const body = await expectCall(200, 'get', '/drivers?verification=PENDING&limit=50', admin);
      expect(body.data.every((d: Body) => d.verification === 'PENDING')).toBe(true);
      // Oldest first, so the newest sign-ups may be on a later page.
      const all = await expectCall(200, 'get', `/drivers?verification=PENDING&limit=50&page=${Math.max(1, Math.ceil(body.meta.total / 50))}`, admin);
      expect(all.data.some((d: Body) => d.userId === driver.id)).toBe(true);
      await expectCall(403, 'get', '/drivers', riderA);
    });

    it('PATCH /drivers/:id/verify: approve or reject a driver', async () => {
      await expectCall(400, 'patch', `/drivers/${driver.id}/verify`, admin, { verification: 'REJECTED' });
      const body = await expectCall(200, 'patch', `/drivers/${driver.id}/verify`, admin, { verification: 'VERIFIED' });
      expect(body.data).toMatchObject({ verification: 'VERIFIED', reviewedBy: admin.id });
      await expectCall(200, 'patch', `/drivers/${otherDriver.id}/verify`, admin, { verification: 'VERIFIED' });
      await expectCall(409, 'patch', `/drivers/${driver.id}/verify`, admin, { verification: 'VERIFIED' });
      await expectCall(404, 'patch', `/drivers/${riderA.id}/verify`, admin, { verification: 'VERIFIED' });
      await expectCall(403, 'patch', `/drivers/${pendingDriver.id}/verify`, riderA, { verification: 'VERIFIED' });
    });

    it('GET /fare-rules: one rule per vehicle type, in Tk', async () => {
      const body = await expectCall(200, 'get', '/fare-rules', admin);
      fareRules = body.data;
      expect(fareRules.map((r) => r.vehicleType)).toEqual(expect.arrayContaining(['BIKE', 'CAR', 'CNG']));
      expect(fareRules).toHaveLength(3);
      expect(fareRules.every((r) => r.baseTk <= r.ceilingBaseTk && r.perKmTk <= r.ceilingPerKmTk)).toBe(true);
      await expectCall(403, 'get', '/fare-rules', riderA);
    });

    it('PATCH /fare-rules/:id: a change makes a new version, never above the legal ceiling', async () => {
      const car = fareRules.find((r) => r.vehicleType === 'CAR');
      let currentId = car.id;
      try {
        const body = await expectCall(200, 'patch', `/fare-rules/${car.id}`, admin, { baseTk: car.ceilingBaseTk, perMinTk: 2 });
        currentId = body.data.id;
        expect(body.data).toMatchObject({ baseTk: car.ceilingBaseTk, perMinTk: 2, effectiveTo: null, updatedBy: admin.id });
        expect(currentId).not.toBe(car.id); // a new row, the old one is closed
        await expectCall(409, 'patch', `/fare-rules/${car.id}`, admin, { baseTk: 10 }); // the old version is replaced
        const current = await expectCall(200, 'get', '/fare-rules', admin);
        expect(current.data).toHaveLength(3);
        expect(current.data.find((r: Body) => r.vehicleType === 'CAR').id).toBe(currentId);
        await expectCall(409, 'patch', `/fare-rules/${currentId}`, admin, { perKmTk: car.ceilingPerKmTk + 1 });
        await expectCall(400, 'patch', `/fare-rules/${currentId}`, admin, { ceilingBaseTk: 1000 });
        await expectCall(400, 'patch', `/fare-rules/${currentId}`, admin, { perMinTk: -1 });
        await expectCall(400, 'patch', `/fare-rules/${currentId}`, admin, {});
        await expectCall(404, 'patch', '/fare-rules/999999', admin, { baseTk: 10 });
        await expectCall(403, 'patch', `/fare-rules/${currentId}`, riderA, { baseTk: 10 });
      } finally {
        await expectCall(200, 'patch', `/fare-rules/${currentId}`, admin, {
          baseTk: car.baseTk,
          perKmTk: car.perKmTk,
          perMinTk: car.perMinTk,
          shareDiscountPercent: car.shareDiscountPercent,
        });
        // The restore is a new version too: later tests must quote against the current rows.
        fareRules = (await expectCall(200, 'get', '/fare-rules', admin)).data;
      }
    });

    it('GET /fare-rules/history: every version of a vehicle type, newest first', async () => {
      const body = await expectCall(200, 'get', '/fare-rules/history?vehicleType=CAR', admin);
      expect(body.data.length).toBeGreaterThanOrEqual(3); // the original, the change and the restore
      expect(body.data.every((r: Body) => r.vehicleType === 'CAR')).toBe(true);
      expect(body.data[0].effectiveTo).toBeNull(); // the newest is the current one
      expect(body.data.slice(1).every((r: Body) => r.effectiveTo !== null)).toBe(true);
      expect(body.data.filter((r: Body) => r.effectiveTo === null)).toHaveLength(1);
      const all = await expectCall(200, 'get', '/fare-rules/history', admin);
      expect(all.meta.total).toBeGreaterThan(body.meta.total);
      await expectCall(400, 'get', '/fare-rules/history?vehicleType=TRUCK', admin);
      await expectCall(403, 'get', '/fare-rules/history', riderA);
    });
  });

  // ------------------------------------------------------------------------------------------
  describe('Driver setup (8 endpoints)', () => {
    it('GET /drivers/me: own driver profile', async () => {
      const body = await expectCall(200, 'get', '/drivers/me', driver);
      expect(body.data).toMatchObject({ userId: driver.id, verification: 'VERIFIED', status: 'OFFLINE' });
      await expectCall(403, 'get', '/drivers/me', riderA);
      await expectCall(401, 'get', '/drivers/me');
    });

    it('POST /vehicles: add a vehicle; seats come from the type', async () => {
      carRegNo = newRegNo();
      const car = await expectCall(201, 'post', '/vehicles', driver, { type: 'CAR', regNo: carRegNo });
      expect(car.data).toMatchObject({ type: 'CAR', seats: 3, driverId: driver.id });
      carId = car.data.id;
      const bike = await expectCall(201, 'post', '/vehicles', driver, { type: 'BIKE', regNo: newRegNo() });
      expect(bike.data.seats).toBe(1);
      bikeId = bike.data.id;
      await expectCall(201, 'post', '/vehicles', otherDriver, { type: 'BIKE', regNo: newRegNo() });

      await expectCall(409, 'post', '/vehicles', driver, { type: 'CAR', regNo: carRegNo });
      await expectCall(400, 'post', '/vehicles', driver, { type: 'CAR', regNo: 'abc' });
      await expectCall(400, 'post', '/vehicles', driver, { type: 'TRUCK', regNo: newRegNo() });
      await expectCall(403, 'post', '/vehicles', riderA, { type: 'CAR', regNo: newRegNo() });
    });

    it('GET /vehicles/my: own vehicles with paging', async () => {
      const body = await expectCall(200, 'get', '/vehicles/my?page=1&limit=10', driver);
      expect(body.data.map((v: Body) => v.id)).toEqual(expect.arrayContaining([carId, bikeId]));
      expect(body.data).toHaveLength(2);
      expect(body.meta).toMatchObject({ page: 1, limit: 10, total: 2 });
      await expectCall(403, 'get', '/vehicles/my', riderA);
    });

    it('GET /vehicles/:id: one of my vehicles', async () => {
      const body = await expectCall(200, 'get', `/vehicles/${carId}`, driver);
      expect(body.data).toMatchObject({ id: carId, regNo: carRegNo });
      await expectCall(403, 'get', `/vehicles/${carId}`, otherDriver);
      await expectCall(404, 'get', '/vehicles/999999', driver);
    });

    it('PATCH /vehicles/:id: change the registration number', async () => {
      const regNo = newRegNo();
      const body = await expectCall(200, 'patch', `/vehicles/${bikeId}`, driver, { regNo });
      expect(body.data.regNo).toBe(regNo);
      await expectCall(409, 'patch', `/vehicles/${bikeId}`, driver, { regNo: carRegNo });
      await expectCall(400, 'patch', `/vehicles/${bikeId}`, driver, { type: 'CAR' });
      await expectCall(403, 'patch', `/vehicles/${bikeId}`, otherDriver, { regNo: newRegNo() });
    });

    it('DELETE /vehicles/:id: soft delete', async () => {
      await expectCall(403, 'delete', `/vehicles/${bikeId}`, otherDriver);
      await expectCall(204, 'delete', `/vehicles/${bikeId}`, driver);
      await expectCall(404, 'get', `/vehicles/${bikeId}`, driver);
      await expectCall(404, 'delete', `/vehicles/${bikeId}`, driver);
    });

    it('PATCH /drivers/me/status: only a verified driver can go online', async () => {
      await expectCall(403, 'patch', '/drivers/me/status', pendingDriver, { status: 'ONLINE' });
      const body = await expectCall(200, 'patch', '/drivers/me/status', driver, { status: 'ONLINE' });
      expect(body.data.status).toBe('ONLINE');
      await expectCall(200, 'patch', '/drivers/me/status', otherDriver, { status: 'ONLINE' });
      await expectCall(400, 'patch', '/drivers/me/status', driver, { status: 'BUSY' });
    });

    it('PUT /drivers/me/location: post the current position', async () => {
      const body = await expectCall(200, 'put', '/drivers/me/location', driver, spot);
      expect(body.data).toMatchObject({ lastLat: spot.lat, lastLng: spot.lng });
      await expectCall(200, 'put', '/drivers/me/location', otherDriver, farAway);
      await expectCall(400, 'put', '/drivers/me/location', driver, { lat: 123, lng: 90 });
      await expectCall(403, 'put', '/drivers/me/location', riderA, spot);
    });
  });

  // ------------------------------------------------------------------------------------------
  describe('A solo ride from booking to rating (15 endpoints)', () => {
    const pickup = near(0.001, 0.0005); // about 120 m from the driver

    it('GET /rides/quote: the documented fare formula, with the legal ceiling', async () => {
      const car = fareRules.find((r) => r.vehicleType === 'CAR');
      const solo = await expectCall(200, 'get', '/rides/quote?vehicle_type=CAR&distance_km=10', riderA);
      const expected = expectedFare(car, 10_000, solo.data.predicted_minutes);
      expect(solo.data).toMatchObject({
        total_fare_bdt: expected.solo,
        shared_fare_bdt: expected.shared,
        brta_ceiling_bdt: expected.ceiling,
        surge_multiplier: 1, // SURGE_ENABLED is off by default
        surge_label: null,
        fare_rule_id: car.id,
        currency: 'BDT',
      });
      expect(solo.data.predicted_minutes).toBeGreaterThanOrEqual(20); // 10 km at 30 km/h, more in rush hour
      expect(solo.data.time_fare_bdt).toBe(car.perMinTk * solo.data.predicted_minutes);
      // Surge is measured around the pickup when it is sent, and both coordinates are needed.
      await expectCall(200, 'get', `/rides/quote?vehicle_type=CAR&distance_km=10&origin_lat=${spot.lat}&origin_lng=${spot.lng}`, riderA);
      await expectCall(400, 'get', `/rides/quote?vehicle_type=CAR&origin_lat=${spot.lat}`, riderA);
      await expectCall(400, 'get', '/rides/quote?vehicle_type=CAR&origin_lat=95&origin_lng=90', riderA);
      const shared = await expectCall(200, 'get', '/rides/quote?vehicle_type=CAR&distance_km=10&is_shared=true', riderA);
      expect(shared.data.fare_share_bdt).toBe(expected.shared);
      await expectCall(400, 'get', '/rides/quote?vehicle_type=BIKE&is_shared=true', riderA);
      await expectCall(400, 'get', '/rides/quote?vehicle_type=TRUCK', riderA);
      await expectCall(400, 'get', '/rides/quote?distance_km=abc', riderA);
      await expectCall(400, 'get', '/rides/quote?vehicle_type=CAR&is_shared=maybe', riderA); // not read as false
      await expectCall(401, 'get', '/rides/quote');
    });

    it('POST /rides: a rider books; the fare is locked and a PIN is issued', async () => {
      const booking = {
        origin: 'E2E pickup',
        destination: 'E2E drop-off',
        vehicle_type: 'CAR',
        is_shared: false,
        origin_lat: pickup.lat,
        origin_lng: pickup.lng,
        dest_lat: farAway.lat,
        dest_lng: farAway.lng,
        distance_km: 6.5,
      };
      const key = { 'Idempotency-Key': randomUUID() };
      const body = await expectCall(201, 'post', '/rides', riderA, booking, key);
      const car = fareRules.find((r) => r.vehicleType === 'CAR');
      const quote = await expectCall(200, 'get', '/rides/quote?vehicle_type=CAR&distance_km=6.5', riderA);
      expect(body.data).toMatchObject({ status: 'REQUESTED', is_shared: false, driver_id: null });
      soloSeat = body.data.passengers[0];
      expect(soloSeat).toMatchObject({
        rider_id: riderA.id,
        status: 'CONFIRMED',
        fare_bdt: expectedFare(car, 6500, quote.data.predicted_minutes).solo,
      });
      expect(soloSeat.pickup_pin).toMatch(/^\d{4}$/);
      soloRideId = body.data.id;

      // Idempotency-Key (S4): a retry with the same key gets the same booking back and books nothing.
      const retry = await call('post', '/rides', riderA, booking, key);
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body.data.id).toBe(soloRideId);
      const after = await expectCall(200, 'get', `/rides/${soloRideId}`, riderA);
      expect(after.data.status).toBe('REQUESTED'); // not replaced by a second booking
      await expectCall(422, 'post', '/rides', riderA, { ...booking, distance_km: 7 }, key);
      await expectCall(400, 'post', '/rides', riderA, booking, { 'Idempotency-Key': '' });

      await expectCall(403, 'post', '/rides', driver, {
        origin_lat: pickup.lat, origin_lng: pickup.lng, dest_lat: farAway.lat, dest_lng: farAway.lng,
      });
      await expectCall(400, 'post', '/rides', riderB, { vehicle_type: 'CAR' });
      await expectCall(400, 'post', '/rides', riderB, {
        vehicle_type: 'BIKE', is_shared: true,
        origin_lat: pickup.lat, origin_lng: pickup.lng, dest_lat: farAway.lat, dest_lng: farAway.lng,
      });
    });

    it('GET /rides/open: an online driver sees nearby requests for a type they own', async () => {
      const body = await expectCall(200, 'get', '/rides/open', driver);
      const mine = body.data.find((r: Body) => r.rideId === soloRideId);
      expect(mine).toMatchObject({ vehicleType: 'CAR', fareTk: soloSeat.fare_bdt });
      expect(mine.distanceKm).toBeLessThan(1);
      const far = await expectCall(200, 'get', '/rides/open', otherDriver); // 6 km away, and owns no car
      expect(far.data.some((r: Body) => r.rideId === soloRideId)).toBe(false);
      await expectCall(403, 'get', '/rides/open', pendingDriver);
      await expectCall(403, 'get', '/rides/open', riderA);
    });

    it('GET /rides/:id: for its riders, its driver and staff; only the rider sees the PIN', async () => {
      const own = await expectCall(200, 'get', `/rides/${soloRideId}`, riderA);
      expect(own.data.passengers[0].pickup_pin).toBe(soloSeat.pickup_pin);
      const staff = await expectCall(200, 'get', `/rides/${soloRideId}`, officerA);
      expect(staff.data.passengers[0]).not.toHaveProperty('pickup_pin');
      await expectCall(403, 'get', `/rides/${soloRideId}`, riderB);
      await expectCall(404, 'get', '/rides/999999', admin);
    });

    it('POST /rides/:id/accept: the first driver wins; the next gets 409', async () => {
      const key = { 'Idempotency-Key': randomUUID() };
      const body = await expectCall(200, 'post', `/rides/${soloRideId}/accept`, driver, undefined, key);
      expect(body.data).toMatchObject({ status: 'ACCEPTED', driverId: driver.id, vehicleId: carId });
      // A retried accept (lost answer on a bad connection) gets the same answer, not a 409.
      const retry = await expectCall(200, 'post', `/rides/${soloRideId}/accept`, driver, undefined, key);
      expect(retry.data).toEqual(body.data);
      await expectCall(409, 'post', `/rides/${soloRideId}/accept`, otherDriver);
      await expectCall(404, 'post', '/rides/999999/accept', otherDriver);
      await expectCall(403, 'post', `/rides/${soloRideId}/accept`, riderA);
    });

    it('POST /rides/:id/arrive: the assigned driver arrives at the pickup', async () => {
      await expectCall(409, 'post', `/rides/${soloRideId}/passengers/${soloSeat.id}/pickup`, driver, {
        pin: soloSeat.pickup_pin,
      }); // not arrived yet
      const body = await expectCall(200, 'post', `/rides/${soloRideId}/arrive`, driver);
      expect(body.data).toMatchObject({ status: 'ARRIVED', passengerId: soloSeat.id });
      await expectCall(403, 'post', `/rides/${soloRideId}/arrive`, otherDriver);
    });

    it('POST /rides/:id/passengers/:pid/pickup: only with the right PIN', async () => {
      const wrongPin = soloSeat.pickup_pin === '0000' ? '1111' : '0000';
      const path = `/rides/${soloRideId}/passengers/${soloSeat.id}/pickup`;
      await expectCall(400, 'post', path, driver, { pin: wrongPin });
      await expectCall(400, 'post', path, driver, { pin: '12' });
      await expectCall(403, 'post', path, otherDriver, { pin: soloSeat.pickup_pin });
      // 5 wrong PINs and the next try waits, even with the right one: a 4-digit PIN cannot be guessed.
      for (let wrong = 2; wrong <= 5; wrong += 1) {
        await expectCall(400, 'post', path, driver, { pin: wrongPin });
      }
      const locked = await expectCall(429, 'post', path, driver, { pin: soloSeat.pickup_pin });
      expect(locked.error).toMatchObject({ code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: expect.any(Number) } });
      app.get(RateLimiter).reset(`pickup-pin:${driver.id}:${soloRideId}:${soloSeat.id}`); // as if 5 minutes passed
      const body = await expectCall(200, 'post', path, driver, { pin: soloSeat.pickup_pin });
      expect(body.data).toMatchObject({ rideStatus: 'IN_PROGRESS', passengerStatus: 'PICKED_UP' });
      await expectCall(409, 'post', path, driver, { pin: soloSeat.pickup_pin });
    });

    it('POST /rides/:id/sos: someone on the ride raises an alert (emailed through Mailpit)', async () => {
      const body = await expectCall(201, 'post', `/rides/${soloRideId}/sos`, riderA, { lat: pickup.lat, lng: pickup.lng });
      expect(body.data, 'is Mailpit running? (docker compose up -d)').toMatchObject({ status: 'SENT', ride_id: soloRideId });
      await expectCall(403, 'post', `/rides/${soloRideId}/sos`, riderB, {});
      await expectCall(404, 'post', '/rides/999999/sos', riderA, {});
    });

    it('POST /sos: an alert with or without a ride', async () => {
      const general = await expectCall(201, 'post', '/sos', riderB, { lat: spot.lat, lng: spot.lng });
      expect(general.data).toMatchObject({ status: 'SENT', ride_id: null });
      const onRide = await expectCall(201, 'post', '/sos', driver, { ride_id: soloRideId });
      expect(onRide.data.ride_id).toBe(soloRideId);
      await expectCall(403, 'post', '/sos', riderB, { ride_id: soloRideId });
      await expectCall(400, 'post', '/sos', riderB, { lat: 100 });
      // NFR-07: 5 alerts in 10 minutes, counting only those that went out (not the 403 and 400 above).
      for (let sent = 2; sent <= 5; sent += 1) {
        await expectCall(201, 'post', '/sos', riderB, {});
      }
      const limited = await expectCall(429, 'post', '/sos', riderB, {});
      expect(limited.error.message).toContain('999');
      app.get(RateLimiter).reset(`sos:${riderB.id}`);
    });

    it('POST /rides/:id/passengers/:pid/dropoff: the last drop-off completes the ride', async () => {
      const path = `/rides/${soloRideId}/passengers/${soloSeat.id}/dropoff`;
      await expectCall(403, 'post', path, otherDriver);
      const body = await expectCall(200, 'post', path, driver);
      expect(body.data).toMatchObject({
        rideStatus: 'COMPLETED',
        passengerStatus: 'DROPPED',
        fareTk: soloSeat.fare_bdt,
      });
      // S3: the cash fare is settled in the same transaction; the driver collects the whole fare.
      expect(body.data.payment).toMatchObject({
        method: 'CASH',
        fareTk: soloSeat.fare_bdt,
        commissionTk: Math.round(soloSeat.fare_bdt * 15) / 100,
        creditUsedTk: 0,
        cashToCollectTk: soloSeat.fare_bdt,
      });
      await expectCall(409, 'post', path, driver);
    });

    it('POST /ratings: rate the other side after the trip, once per direction', async () => {
      const body = await expectCall(201, 'post', '/ratings', riderA, {
        ride_id: soloRideId, ratee_id: driver.id, score: 5, comment: 'Polite and on time',
      });
      expect(body.data).toMatchObject({ from_user_id: riderA.id, to_user_id: driver.id, stars: 5 });
      await expectCall(201, 'post', '/ratings', driver, { ride_id: soloRideId, ratee_id: riderA.id, score: 4 });
      await expectCall(409, 'post', '/ratings', riderA, { ride_id: soloRideId, ratee_id: driver.id, score: 3 });
      await expectCall(403, 'post', '/ratings', riderB, { ride_id: soloRideId, ratee_id: driver.id, score: 1 });
      await expectCall(400, 'post', '/ratings', riderA, { ride_id: soloRideId, ratee_id: riderA.id, score: 5 });
      await expectCall(400, 'post', '/ratings', riderA, { ride_id: soloRideId, ratee_id: driver.id, score: 6 });
      await expectCall(404, 'post', '/ratings', riderA, { ride_id: 999999, ratee_id: driver.id, score: 5 });
    });

    it('GET /rides/my: rides I booked, joined or drove, newest first', async () => {
      const rider = await expectCall(200, 'get', '/rides/my', riderA);
      expect(rider.data[0]).toMatchObject({ id: soloRideId, status: 'COMPLETED' });
      expect(rider.meta).toMatchObject({ page: 1, limit: 10, total: 1 });
      const drove = await expectCall(200, 'get', '/rides/my?limit=5', driver);
      expect(drove.data.some((r: Body) => r.id === soloRideId)).toBe(true);
      await expectCall(401, 'get', '/rides/my');
    });

    it('GET /rides: every ride, for Support and Admin', async () => {
      const all = await expectCall(200, 'get', '/rides?limit=50', admin);
      expect(all.data.some((r: Body) => r.id === soloRideId)).toBe(true);
      const done = await expectCall(200, 'get', '/rides?status=COMPLETED&limit=50', officerA);
      expect(done.data.every((r: Body) => r.status === 'COMPLETED')).toBe(true);
      await expectCall(403, 'get', '/rides', riderA);
      await expectCall(400, 'get', '/rides?status=FLYING', admin);
    });

    it('POST /rides/:id/cancel: riders cancel their seat, drivers the whole ride', async () => {
      const route = { origin_lat: pickup.lat, origin_lng: pickup.lng, dest_lat: farAway.lat, dest_lng: farAway.lng };
      const first = await expectCall(201, 'post', '/rides', riderA, route);
      const second = await expectCall(201, 'post', '/rides', riderA, route); // replaces the waiting one
      const replaced = await expectCall(200, 'get', `/rides/${first.data.id}`, riderA);
      expect(replaced.data).toMatchObject({ status: 'CANCELLED', cancel_reason: 'NO_DRIVER_FOUND' });

      const cancelled = await expectCall(201, 'post', `/rides/${second.data.id}/cancel`, riderA);
      expect(cancelled.data).toMatchObject({ status: 'CANCELLED', cancel_reason: 'RIDER_CANCELLED' });
      await expectCall(409, 'post', `/rides/${second.data.id}/cancel`, riderA);
      await expectCall(403, 'post', `/rides/${soloRideId}/cancel`, riderB); // not on it: 403 before any state
      await expectCall(404, 'post', '/rides/999999/cancel', riderB);

      const booked = await expectCall(201, 'post', '/rides', riderB, route);
      await expectCall(200, 'post', `/rides/${booked.data.id}/accept`, driver);
      const byDriver = await expectCall(201, 'post', `/rides/${booked.data.id}/cancel`, driver);
      // S10: the rider keeps the booking and it goes back to dispatch (never to this driver again); with
      // no other driver nearby it ends as "no drivers", and the rider can retry.
      expect(byDriver.data).toMatchObject({ status: 'REQUESTED', driver_id: null, cancel_reason: null, dispatch_status: 'SEARCHING' });
      expect((await expectCall(200, 'get', `/rides/${booked.data.id}`, riderB)).data.dispatch_status).toBe('NO_DRIVERS');
      expect(byDriver.data.passengers.every((p: Body) => p.status === 'CONFIRMED')).toBe(true);
      // S13: the rider pays nothing when the driver cancels, and it is counted as the driver's metric.
      expect(byDriver.data.cancellation).toMatchObject({ fee_charged: false, fee_bdt: 0, reason: 'DRIVER_CANCELLED' });
      const [metric] = await app.get(DataSource).query('SELECT cancelled_by_driver_id FROM rides WHERE id = $1', [booked.data.id]);
      expect(metric.cancelled_by_driver_id).not.toBeNull();
      await expectCall(409, 'post', `/rides/${booked.data.id}/accept`, driver); // never to that driver again
      expect(cancelled.data.cancellation).toMatchObject({ fee_charged: false, reason: 'NO_DRIVER_YET' });
    });

    it('GET /rides/:id/cancel-fee and POST /rides/:id/cancel: free for 2 minutes after accept, then a fee goes to the driver', async () => {
      const db = app.get(DataSource);
      const route = { origin_lat: pickup.lat, origin_lng: pickup.lng, dest_lat: farAway.lat, dest_lng: farAway.lng };
      const booked = await expectCall(201, 'post', '/rides', riderB, route);
      const path = `/rides/${booked.data.id}/cancel-fee`;
      expect((await expectCall(200, 'get', path, riderB)).data).toMatchObject({ fee_charged: false, reason: 'NO_DRIVER_YET' });
      await expectCall(404, 'get', path, riderA); // not on it: same 404 as a missing ride
      await expectCall(403, 'get', path, driver); // riders only
      await expectCall(404, 'get', '/rides/999999/cancel-fee', riderB);

      await expectCall(200, 'post', `/rides/${booked.data.id}/accept`, driver);
      const free = await expectCall(200, 'get', path, riderB);
      expect(free.data).toMatchObject({ fee_charged: false, fee_bdt: 0, reason: 'WITHIN_FREE_WINDOW' });

      // Only the test moves the clock: as if the driver had accepted 5 minutes ago.
      await db.query(`UPDATE rides SET accepted_at = now() - interval '5 minutes' WHERE id = $1`, [booked.data.id]);
      await db.query(`UPDATE ride_passengers SET created_at = now() - interval '6 minutes' WHERE ride_id = $1`, [booked.data.id]);
      const quote = await expectCall(200, 'get', path, riderB);
      expect(quote.data).toMatchObject({ fee_charged: true, fee_bdt: 30, reason: 'FREE_WINDOW_ENDED' });

      const cancelled = await expectCall(201, 'post', `/rides/${booked.data.id}/cancel`, riderB);
      expect(cancelled.data).toMatchObject({ status: 'CANCELLED', cancellation: { fee_charged: true, fee_bdt: 30, taken_from: 'DUES' } });
      const [seat] = await db.query('SELECT cancel_fee_paisa, cancel_fee_driver_id FROM ride_passengers WHERE ride_id = $1', [booked.data.id]);
      expect(seat.cancel_fee_paisa).toBe(3000);
      await expectCall(409, 'get', path, riderB); // closed now
      // The rider owes the fee, and it is on the driver's earnings.
      expect((await expectCall(200, 'get', '/riders/me/balance', riderB)).data.feesOwedTk).toBeGreaterThanOrEqual(30);
      const earnings = await expectCall(200, 'get', '/drivers/me/earnings', driver);
      expect(earnings.data.rideEarnings.cancellationFeesEarnedTk).toBeGreaterThanOrEqual(30);
    });

    it('POST /rides/:id/passengers/:pid/no-show: after 5 minutes at the pickup, the seat is freed', async () => {
      const route = { origin_lat: pickup.lat, origin_lng: pickup.lng, dest_lat: farAway.lat, dest_lng: farAway.lng };
      const booked = await expectCall(201, 'post', '/rides', riderB, route);
      const rideId = booked.data.id;
      const seat = booked.data.passengers[0];
      const path = `/rides/${rideId}/passengers/${seat.id}/no-show`;
      await expectCall(200, 'post', `/rides/${rideId}/accept`, driver);
      await expectCall(409, 'post', path, driver); // not arrived yet
      await expectCall(200, 'post', `/rides/${rideId}/arrive`, driver);
      const tooSoon = await expectCall(409, 'post', path, driver);
      expect(tooSoon.error.message).toMatch(/^Wait \d+ more seconds/);
      await expectCall(403, 'post', path, otherDriver);
      await expectCall(404, 'post', `/rides/${rideId}/passengers/999999/no-show`, driver);

      // Only the test moves the clock: as if the driver had waited 6 minutes.
      await app.get(DataSource).query(
        `UPDATE ride_passengers SET arrived_at = now() - interval '6 minutes' WHERE id = $1`,
        [seat.id],
      );
      const body = await expectCall(200, 'post', path, driver);
      expect(body.data).toMatchObject({ rideId, rideStatus: 'CANCELLED', passengerId: seat.id, passengerStatus: 'NO_SHOW' });
      await expectCall(409, 'post', path, driver); // already closed
      const ride = await expectCall(200, 'get', `/rides/${rideId}`, riderB);
      expect(ride.data).toMatchObject({ status: 'CANCELLED', cancel_reason: 'RIDER_CANCELLED' });
    });
  });

  // ------------------------------------------------------------------------------------------
  describe('A shared ride: offers, join requests and invites (8 endpoints)', () => {
    const joinTrip = { pickup_lat: spot.lat, pickup_lng: spot.lng, dropoff_lat: farAway.lat, dropoff_lng: farAway.lng };

    it('POST /route-offers: an online driver offers free seats on the way', async () => {
      const body = await expectCall(201, 'post', '/route-offers', driver, {
        vehicleId: carId,
        fromLat: spot.lat,
        fromLng: spot.lng,
        toLat: farAway.lat,
        toLng: farAway.lng,
        seatsOffered: 2,
        validForMinutes: 30,
      });
      expect(body.data).toMatchObject({ status: 'OPEN', rideId: null, vehicleId: carId, seatsOffered: 2 });
      offerId = body.data.id;

      const offer = { fromLat: spot.lat, fromLng: spot.lng, toLat: farAway.lat, toLng: farAway.lng, seatsOffered: 1 };
      await expectCall(409, 'post', '/route-offers', driver, { vehicleId: carId, ...offer }); // one open offer at a time
      await expectCall(403, 'post', '/route-offers', otherDriver, { vehicleId: carId, ...offer }); // not their car
      const bikes = await expectCall(200, 'get', '/vehicles/my', otherDriver);
      await expectCall(400, 'post', '/route-offers', otherDriver, { vehicleId: bikes.data[0].id, ...offer });
      await expectCall(403, 'post', '/route-offers', pendingDriver, { vehicleId: carId, ...offer });
      await expectCall(409, 'delete', `/vehicles/${carId}`, driver); // its car has an open offer
    });

    it('GET /route-offers/my: my open offer, or null', async () => {
      const mine = await expectCall(200, 'get', '/route-offers/my', driver);
      expect(mine.data).toMatchObject({ id: offerId, status: 'OPEN', seatsOffered: 2, toLat: expect.closeTo(farAway.lat, 5) });
      expect((await expectCall(200, 'get', '/route-offers/my', otherDriver)).data).toBeNull();
      await expectCall(403, 'get', '/route-offers/my', riderB);
      await expectCall(401, 'get', '/route-offers/my');
    });

    it('GET /route-offers/nearby: open offers and shared rides with free seats near a point', async () => {
      const body = await expectCall(200, 'get', `/route-offers/nearby?lat=${spot.lat}&lng=${spot.lng}&radius_km=3`, riderB);
      expect(body.data).toContainEqual(expect.objectContaining({ kind: 'ROUTE_OFFER', route_offer_id: offerId, driver_id: driver.id, driver_first_name: 'E2E' }));
      const far = await expectCall(200, 'get', `/route-offers/nearby?lat=${farAway.lat}&lng=${farAway.lng}&radius_km=1`, riderB);
      expect(far.data.some((o: Body) => o.route_offer_id === offerId)).toBe(false);
      await expectCall(400, 'get', '/route-offers/nearby?lat=abc', riderB);
    });

    it('POST /join-requests: a rider asks to join; the shared fare is quoted', async () => {
      const body = await expectCall(201, 'post', '/join-requests', riderB, { route_offer_id: offerId, ...joinTrip });
      expect(body.data).toMatchObject({ status: 'PENDING', initiated_by: 'RIDER', rider_id: riderB.id, driver_id: driver.id, seats: 1 });
      expect(body.data.quoted_fare_bdt).toBeLessThanOrEqual(body.data.ceiling_bdt);
      requestOfB = body.data.id;
      const fromA = await expectCall(201, 'post', '/join-requests', riderA, { route_offer_id: offerId, ...joinTrip });
      requestOfA = fromA.data.id;

      await expectCall(409, 'post', '/join-requests', riderB, { route_offer_id: offerId, ...joinTrip });
      await expectCall(400, 'post', '/join-requests', riderB, { ride_id: soloRideId, route_offer_id: offerId, ...joinTrip });
      await expectCall(400, 'post', '/join-requests', riderB, joinTrip);
      await expectCall(403, 'post', '/join-requests', otherDriver, { route_offer_id: offerId, ...joinTrip });
      await expectCall(404, 'post', '/join-requests', riderC, { route_offer_id: 999999, ...joinTrip });
      await expectCall(409, 'post', '/join-requests', riderC, { ride_id: soloRideId, ...joinTrip }); // a finished ride
    });

    it('GET /join-requests/my: requests I sent or received', async () => {
      const sent = await expectCall(200, 'get', '/join-requests/my', riderB);
      expect(sent.data.find((r: Body) => r.id === requestOfB)).toMatchObject({ rider_first_name: 'E2E', driver_first_name: 'E2E' });
      const received = await expectCall(200, 'get', '/join-requests/my', driver);
      expect(received.data.map((r: Body) => r.id)).toEqual(expect.arrayContaining([requestOfA, requestOfB]));
      await expectCall(401, 'get', '/join-requests/my');
    });

    it('POST /join-requests/:id/accept: the seat transaction', async () => {
      await expectCall(403, 'post', `/join-requests/${requestOfB}/accept`, riderB); // the rider can't accept their own request
      const body = await expectCall(201, 'post', `/join-requests/${requestOfB}/accept`, driver);
      expect(body.data.status).toBe('ACCEPTED');
      expect(body.data.seat).toMatchObject({ rider_id: riderB.id, status: 'CONFIRMED' });
      await expectCall(409, 'post', `/join-requests/${requestOfB}/accept`, driver);
      await expectCall(404, 'post', '/join-requests/999999/accept', driver);

      const rides = await expectCall(200, 'get', '/rides/my', riderB);
      const ride = rides.data.find((r: Body) => r.passengers.some((p: Body) => p.join_request_id === requestOfB));
      expect(ride).toMatchObject({ is_shared: true, status: 'ACCEPTED', driver_id: driver.id, seats_total: 2, seats_free: 1 });
      sharedRideId = ride.id;
    });

    it('POST /join-requests/:id/decline: the other side says no', async () => {
      const body = await expectCall(201, 'post', `/join-requests/${requestOfA}/decline`, driver);
      expect(body.data.status).toBe('DECLINED');
      await expectCall(409, 'post', `/join-requests/${requestOfA}/decline`, driver);
      await expectCall(404, 'post', '/join-requests/999999/decline', driver);
    });

    it('POST /rides/:id/invites: the driver invites a waiting rider at the shared fare', async () => {
      const waiting = await expectCall(201, 'post', '/rides', riderC, {
        vehicle_type: 'CAR',
        is_shared: true,
        origin_lat: near(0.002, 0).lat,
        origin_lng: near(0.002, 0).lng,
        dest_lat: farAway.lat,
        dest_lng: farAway.lng,
      });
      waitingRideOfC = waiting.data.id;
      const ownSharedFare = waiting.data.passengers[0].fare_bdt;

      const body = await expectCall(201, 'post', `/rides/${sharedRideId}/invites`, driver, { waitingRideId: waitingRideOfC });
      expect(body.data).toMatchObject({ initiatedBy: 'DRIVER', riderId: riderC.id, status: 'PENDING', waitingRideId: waitingRideOfC });
      // Same formula as the rider's own shared booking (fare_rules share discount), not a different one.
      expect(body.data.quotedFareTk).toBe(ownSharedFare);
      const inviteId = body.data.id;

      await expectCall(409, 'post', `/rides/${sharedRideId}/invites`, driver, { waitingRideId: waitingRideOfC });
      await expectCall(403, 'post', `/rides/${sharedRideId}/invites`, otherDriver, { waitingRideId: waitingRideOfC });
      await expectCall(409, 'post', `/rides/${soloRideId}/invites`, driver, { waitingRideId: waitingRideOfC });

      // The rider answers the invite (the same accept endpoint, from the other side).
      await expectCall(403, 'post', `/join-requests/${inviteId}/accept`, driver);
      const accepted = await expectCall(201, 'post', `/join-requests/${inviteId}/accept`, riderC);
      expect(accepted.data.seat).toMatchObject({ rider_id: riderC.id, status: 'CONFIRMED' });
      const old = await expectCall(200, 'get', `/rides/${waitingRideOfC}`, riderC);
      expect(old.data).toMatchObject({ status: 'CANCELLED', cancel_reason: 'JOINED_ANOTHER_RIDE' });
      const ride = await expectCall(200, 'get', `/rides/${sharedRideId}`, driver);
      expect(ride.data.seats_free).toBe(0);
    });

    it('DELETE /route-offers/:id: withdraw an offer', async () => {
      await expectCall(403, 'delete', `/route-offers/${offerId}`, otherDriver);
      const body = await expectCall(200, 'delete', `/route-offers/${offerId}`, driver);
      expect(body.data.status).toBe('WITHDRAWN');
      expect((await expectCall(200, 'get', '/route-offers/my', driver)).data).toBeNull();
      await expectCall(409, 'delete', `/route-offers/${offerId}`, driver);
      await expectCall(404, 'delete', '/route-offers/999999', driver);
    });

    it('(flow) the shared ride: two pickups, two drop-offs, seats freed, co-riders rate', async () => {
      const seats = (await expectCall(200, 'get', `/rides/${sharedRideId}`, admin)).data.passengers;
      const pinOf = async (rider: Who) =>
        (await expectCall(200, 'get', `/rides/${sharedRideId}`, rider)).data.passengers.find((p: Body) => p.rider_id === rider.id);
      const seatB = await pinOf(riderB);
      const seatC = await pinOf(riderC);
      expect(seats).toHaveLength(2);

      await expectCall(409, 'delete', `/vehicles/${carId}`, driver); // its car is on an active ride
      expect((await expectCall(200, 'post', `/rides/${sharedRideId}/arrive`, driver)).data.passengerId).toBe(seatB.id);
      await expectCall(200, 'post', `/rides/${sharedRideId}/passengers/${seatB.id}/pickup`, driver, { pin: seatB.pickup_pin });
      expect((await expectCall(200, 'post', `/rides/${sharedRideId}/arrive`, driver)).data.passengerId).toBe(seatC.id);
      await expectCall(200, 'post', `/rides/${sharedRideId}/passengers/${seatC.id}/pickup`, driver, { pin: seatC.pickup_pin });

      const firstOff = await expectCall(200, 'post', `/rides/${sharedRideId}/passengers/${seatB.id}/dropoff`, driver);
      expect(firstOff.data).toMatchObject({ rideStatus: 'IN_PROGRESS', seatsFree: 1 });
      await expectCall(201, 'post', '/ratings', riderB, { ride_id: sharedRideId, ratee_id: riderC.id, score: 4 });
      const lastOff = await expectCall(200, 'post', `/rides/${sharedRideId}/passengers/${seatC.id}/dropoff`, driver);
      expect(lastOff.data).toMatchObject({ rideStatus: 'COMPLETED', seatsFree: 2 });

      // FR-SH-8: a co-rider sees the other rider's first name and rating, never the phone or stops.
      const coRider = (await expectCall(200, 'get', `/rides/${sharedRideId}`, riderB)).data.passengers.find((p: Body) => p.rider_id === riderC.id);
      expect(coRider).toMatchObject({ rider_first_name: 'E2E', rider_rating: 4 });
      for (const hidden of ['phone', 'pickup', 'drop', 'fare_bdt', 'pickup_pin']) {
        expect(coRider).not.toHaveProperty(hidden);
      }

      // The riders look for the right vehicle: the driver's first name, stars and number plate.
      const car = (await expectCall(200, 'get', `/vehicles/${carId}`, driver)).data;
      const listed = (await expectCall(200, 'get', '/rides/my?limit=50', riderB)).data.find((r: Body) => r.id === sharedRideId);
      expect(listed).toMatchObject({ driver_first_name: 'E2E', vehicle_reg_no: car.regNo ?? car.reg_no });
      expect(listed.vehicle_reg_no).toEqual(expect.any(String));
    });
  });

  // ------------------------------------------------------------------------------------------
  describe('The ledger: earnings, dues, change and the books (6 endpoints)', () => {
    it('GET /drivers/me/earnings: the commission on each cash fare is owed by the driver', async () => {
      const body = await expectCall(200, 'get', '/drivers/me/earnings?limit=50', driver);
      const fares = body.data.entries.filter((e: Body) => e.kind === 'CASH_FARE');
      expect(fares.length).toBeGreaterThanOrEqual(3); // the solo ride and both shared seats
      const solo = fares.find((e: Body) => e.ridePassengerId === soloSeat.id);
      expect(solo).toMatchObject({ account: 'DRIVER_DUES', amountTk: -Math.round(soloSeat.fare_bdt * 15) / 100 });
      expect(body.data.duesTk).toBeGreaterThan(0);
      expect(body.data.netTk).toBe(Math.round((body.data.earningsTk - body.data.duesTk) * 100) / 100);
      expect(body.data.canGoOnline).toBe(true);
      const firstPage = await expectCall(200, 'get', '/drivers/me/earnings?limit=1', driver);
      expect(firstPage.meta.nextCursor).toBe(firstPage.data.entries[0].id);
      const secondPage = await expectCall(200, 'get', `/drivers/me/earnings?limit=1&cursor=${firstPage.meta.nextCursor}`, driver);
      expect(secondPage.data.entries[0].id).toBeLessThan(firstPage.data.entries[0].id);
      await expectCall(403, 'get', '/drivers/me/earnings', riderA);
      await expectCall(400, 'get', '/drivers/me/earnings?limit=500', driver);
      // S13: cancellation fees, cash fares and net cash earnings come from the ride rows.
      expect(body.data.rideEarnings).toMatchObject({
        periodFrom: null,
        cancellationFeesEarnedTk: expect.any(Number),
        cashFaresCollectedTk: expect.any(Number),
        netCashEarningsTk: expect.any(Number),
      });
      expect(body.data.rideEarnings.cashFaresCollectedTk).toBeGreaterThan(0);
      expect(body.data.rideEarnings.netCashEarningsTk).toBeLessThan(body.data.rideEarnings.cashFaresCollectedTk);
      const future = await expectCall(200, 'get', '/drivers/me/earnings?from=2999-01-01T00:00:00Z', driver);
      expect(future.data.rideEarnings).toMatchObject({ cashFaresCollectedTk: 0, cancellationFeesEarnedTk: 0 });
      await expectCall(400, 'get', '/drivers/me/earnings?from=2027-01-02&to=2027-01-01', driver);
      await expectCall(400, 'get', '/drivers/me/earnings?from=yesterday', driver);
    });

    it("POST /rides/:id/passengers/:pid/change: change the driver couldn't give becomes ride credit", async () => {
      const path = `/rides/${soloRideId}/passengers/${soloSeat.id}/change`;
      await expectCall(403, 'post', path, otherDriver, { changeTk: 40 });
      await expectCall(400, 'post', path, driver, { changeTk: 0 });
      await expectCall(400, 'post', path, driver, { changeTk: 5000 }); // above MAX_CHANGE_TK
      const body = await expectCall(200, 'post', path, driver, { changeTk: 40 });
      expect(body.data).toMatchObject({ passengerId: soloSeat.id, riderId: riderA.id, changeTk: 40, recorded: true });
      const again = await expectCall(200, 'post', path, driver, { changeTk: 55 });
      expect(again.data).toMatchObject({ changeTk: 40, recorded: false }); // once per seat: the first amount stands
      await expectCall(404, 'post', `/rides/${soloRideId}/passengers/999999/change`, driver, { changeTk: 10 });
    });

    it('GET /riders/me/balance: the rider sees the credit; it pays part of the next cash fare', async () => {
      const body = await expectCall(200, 'get', '/riders/me/balance', riderA);
      expect(body.data).toMatchObject({ creditTk: 40, feesOwedTk: 0 });
      expect(body.data.entries[0]).toMatchObject({ kind: 'CHANGE_TO_CREDIT', account: 'RIDER_CREDIT', amountTk: 40 });
      expect(body.meta.nextCursor).toBeNull();
      await expectCall(403, 'get', '/riders/me/balance', driver);
    });

    it('GET /ledger/check, /ledger/accounts and /ledger/transfers: the books balance (NFR-04)', async () => {
      const check = await expectCall(200, 'get', '/ledger/check', officerA);
      expect(check.data).toMatchObject({ balanced: true, unbalanced: [] });
      expect(check.data.transfersChecked).toBeGreaterThan(0);
      const accounts = await expectCall(200, 'get', '/ledger/accounts', admin);
      expect(accounts.data.totalTk).toBe(0);
      expect(accounts.data.accounts.map((a: Body) => a.kind)).toContain('PLATFORM_COMMISSION');
      const transfers = await expectCall(200, 'get', '/ledger/transfers?limit=2', admin);
      expect(transfers.data).toHaveLength(2);
      expect(transfers.data[0].lines.reduce((sum: number, l: Body) => sum + Math.round(l.amountTk * 100), 0)).toBe(0);
      const next = await expectCall(200, 'get', `/ledger/transfers?limit=2&cursor=${transfers.meta.nextCursor}`, admin);
      expect(next.data[0].id).toBeLessThan(transfers.data[1].id + 1);
      await expectCall(403, 'get', '/ledger/check', driver);
      await expectCall(403, 'get', '/ledger/accounts', riderA);
    });
  });

  // ------------------------------------------------------------------------------------------
  describe('Payments: bKash through the fake provider, refunds and the nightly check (11 endpoints)', () => {
    const pickup = near(0.001, 0.0005);
    let paidRideId: number;
    let paidSeat: Body;
    let paymentId: number;
    let providerRef: string;
    const duesPayments: number[] = [];

    /** The payer on the fake checkout page: pays (or not) and is sent back to the app. */
    const visitCheckout = (checkoutUrl: string, outcome = 'success') =>
      request(app.getHttpServer()).get(`${new URL(checkoutUrl).pathname}?outcome=${outcome}`);

    it('POST /drivers/me/dues/settle: a driver pays their dues by bKash', async () => {
      const before = await expectCall(200, 'get', '/drivers/me/earnings', driver);
      const owedTk = -before.data.netTk;
      expect(owedTk).toBeGreaterThan(10); // the commission on three cash fares, and the change

      await expectCall(403, 'post', '/drivers/me/dues/settle', riderA, {});
      await expectCall(400, 'post', '/drivers/me/dues/settle', driver, { amountTk: owedTk + 1 });
      await expectCall(400, 'post', '/drivers/me/dues/settle', driver, { amountTk: 0 });
      const part = await expectCall(201, 'post', '/drivers/me/dues/settle', driver, { amountTk: 10 });
      expect(part.data).toMatchObject({ purpose: 'DRIVER_DUES', status: 'PENDING', amountTk: 10, payerUserId: driver.id });
      await expectCall(409, 'post', '/drivers/me/dues/settle', driver, {}); // one dues payment at a time
      const back = await visitCheckout(part.data.checkoutUrl);
      expect(back.status).toBe(302);
      expect(back.headers.location).toMatch(/^http:\/\/localhost:3001\/payments\/return\?paymentID=/);
      const paid = await expectCall(200, 'post', `/payments/${part.data.id}/confirm`, driver, { status: 'success' });
      expect(paid.data.status).toBe('SUCCEEDED');
      duesPayments.push(part.data.id);

      const after = await expectCall(200, 'get', '/drivers/me/earnings', driver);
      expect(after.data.duesTk).toBe(Math.round((before.data.duesTk - 10) * 100) / 100);
      expect(after.data.entries[0]).toMatchObject({ kind: 'DUES_PAID', account: 'DRIVER_DUES', amountTk: 10, paymentIntentId: part.data.id });

      // Then all the rest: the driver owes nothing more.
      await expectCall(400, 'post', '/drivers/me/dues/settle', driver, { returnTo: 'https://elsewhere.example' });
      const rest = await expectCall(201, 'post', '/drivers/me/dues/settle', driver, { returnTo: 'DRIVER_APP' });
      expect(rest.data.amountTk).toBe(Math.round((owedTk - 10) * 100) / 100);
      expect((await visitCheckout(rest.data.checkoutUrl)).headers.location).toMatch(/^http:\/\/localhost:3003\//);
      await expectCall(200, 'post', `/payments/${rest.data.id}/confirm`, driver, { status: 'success' });
      duesPayments.push(rest.data.id);
      await expectCall(409, 'post', '/drivers/me/dues/settle', driver, {});
    });

    it('POST /rides/:id/payment: a rider pays the locked fare before the ride', async () => {
      const booking = await expectCall(201, 'post', '/rides', riderB, {
        vehicle_type: 'CAR',
        is_shared: false,
        origin_lat: pickup.lat,
        origin_lng: pickup.lng,
        dest_lat: farAway.lat,
        dest_lng: farAway.lng,
      });
      paidRideId = booking.data.id;
      paidSeat = booking.data.passengers[0];

      const body = await expectCall(201, 'post', `/rides/${paidRideId}/payment`, riderB);
      expect(body.data).toMatchObject({
        purpose: 'RIDE_FARE',
        status: 'PENDING',
        provider: 'FAKE',
        amountTk: paidSeat.fare_bdt,
        payerUserId: riderB.id,
        ridePassengerId: paidSeat.id,
        refunds: [],
      });
      paymentId = body.data.id;
      providerRef = body.data.providerRef;
      expect(body.data.checkoutUrl).toContain(`/api/v1/payments/fake-checkout/${providerRef}`);
      // Pressing pay again returns the same checkout.
      expect((await expectCall(201, 'post', `/rides/${paidRideId}/payment`, riderB)).data.id).toBe(paymentId);
      await expectCall(403, 'post', `/rides/${paidRideId}/payment`, riderA); // no seat on this ride
      await expectCall(403, 'post', `/rides/${paidRideId}/payment`, driver); // riders pay their own fare
      await expectCall(404, 'post', '/rides/999999/payment', riderB);
      await expectCall(409, 'post', `/rides/${soloRideId}/payment`, riderA); // that trip is over
    });

    it('GET /payments/fake-checkout/:ref: the test checkout page pays and sends the payer back', async () => {
      const res = await visitCheckout(`http://api/api/v1/payments/fake-checkout/${providerRef}`);
      expect(res.status).toBe(302);
      const back = new URL(res.headers.location);
      expect(back.searchParams.get('paymentID')).toBe(providerRef);
      expect(back.searchParams.get('status')).toBe('success');
      expect((await visitCheckout('http://api/api/v1/payments/fake-checkout/FAKE-0-unknown')).status).toBe(404);
    });

    it('POST /payments/:id/confirm: the API asks the provider, then holds the fare until the drop-off', async () => {
      await expectCall(403, 'post', `/payments/${paymentId}/confirm`, riderA, { status: 'success' });
      await expectCall(400, 'post', `/payments/${paymentId}/confirm`, riderB, { status: 'paid' });
      const body = await expectCall(200, 'post', `/payments/${paymentId}/confirm`, riderB, { status: 'success', paymentID: providerRef });
      expect(body.data).toMatchObject({ status: 'SUCCEEDED', checkoutUrl: null, refundedTk: 0 });
      expect(body.data.providerTrxId).toMatch(/^FAKETRX\d{6}$/);
      const again = await expectCall(200, 'post', `/payments/${paymentId}/confirm`, riderB, { status: 'success' });
      expect(again.data).toMatchObject({ status: 'SUCCEEDED', completedAt: body.data.completedAt });
      await expectCall(404, 'post', '/payments/999999/confirm', riderB, {});
      await expectCall(409, 'post', `/rides/${paidRideId}/payment`, riderB); // already paid
      const transfers = await expectCall(200, 'get', '/ledger/transfers?limit=10', admin);
      expect(transfers.data.filter((t: Body) => t.businessKey === `payment:${paymentId}`)).toHaveLength(1);
    });

    it('(flow) a ride paid by bKash: the driver collects no cash; the fare becomes their earnings', async () => {
      await expectCall(200, 'post', `/rides/${paidRideId}/accept`, driver);
      await expectCall(200, 'post', `/rides/${paidRideId}/arrive`, driver);
      await expectCall(200, 'post', `/rides/${paidRideId}/passengers/${paidSeat.id}/pickup`, driver, { pin: paidSeat.pickup_pin });
      const body = await expectCall(200, 'post', `/rides/${paidRideId}/passengers/${paidSeat.id}/dropoff`, driver);
      const commissionTk = Math.round(paidSeat.fare_bdt * 15) / 100;
      expect(body.data.payment).toMatchObject({
        method: 'BKASH',
        paidByBkashTk: paidSeat.fare_bdt,
        cashToCollectTk: 0,
        overpaidTk: 0,
        commissionTk,
      });
      const earnings = await expectCall(200, 'get', '/drivers/me/earnings', driver);
      expect(earnings.data.entries[0]).toMatchObject({
        kind: 'DIGITAL_FARE',
        account: 'DRIVER_EARNINGS',
        ridePassengerId: paidSeat.id,
        amountTk: Math.round((paidSeat.fare_bdt - commissionTk) * 100) / 100,
      });
      // No cash changed hands, so there is no change to record.
      await expectCall(409, 'post', `/rides/${paidRideId}/passengers/${paidSeat.id}/change`, driver, { changeTk: 10 });
    });

    it('GET /payments/my and GET /payments/:id: the payer and staff see a payment', async () => {
      const mine = await expectCall(200, 'get', '/payments/my?limit=5', riderB);
      expect(mine.data[0]).toMatchObject({ id: paymentId, status: 'SUCCEEDED', ridePassengerId: paidSeat.id });
      expect(mine.meta).toMatchObject({ page: 1, limit: 5, total: 1 });
      const one = await expectCall(200, 'get', `/payments/${paymentId}`, riderB);
      expect(one.data).toMatchObject({ id: paymentId, amountTk: paidSeat.fare_bdt });
      await expectCall(200, 'get', `/payments/${paymentId}`, officerA);
      await expectCall(403, 'get', `/payments/${paymentId}`, riderA);
      await expectCall(404, 'get', '/payments/999999', admin);
      await expectCall(401, 'get', '/payments/my');
    });

    it('GET /payments: every payment, filtered by status and purpose (Admin / Support)', async () => {
      const body = await expectCall(200, 'get', '/payments?status=SUCCEEDED&purpose=DRIVER_DUES&limit=50', officerA);
      expect(body.data.every((p: Body) => p.status === 'SUCCEEDED' && p.purpose === 'DRIVER_DUES')).toBe(true);
      expect(body.data.map((p: Body) => p.id)).toEqual(expect.arrayContaining(duesPayments));
      expect(body.meta.total).toBeGreaterThanOrEqual(2);
      await expectCall(400, 'get', '/payments?status=PAID', admin);
      await expectCall(403, 'get', '/payments', riderB);
    });

    it('POST /payments/:id/refund: support refunds part of a fare after the drop-off', async () => {
      const refund = { amountTk: 20, reason: 'Overcharged: the driver took a longer route' };
      await expectCall(403, 'post', `/payments/${paymentId}/refund`, riderB, refund);
      await expectCall(400, 'post', `/payments/${paymentId}/refund`, officerA, { amountTk: 20 }); // a reason is needed
      await expectCall(400, 'post', `/payments/${paymentId}/refund`, officerA, { ...refund, amountTk: 10.555 });
      await expectCall(409, 'post', `/payments/${paymentId}/refund`, officerA, { ...refund, amountTk: paidSeat.fare_bdt + 1 });
      await expectCall(404, 'post', `/payments/${paymentId}/refund`, officerA, { ...refund, caseId: 999999 });
      await expectCall(404, 'post', '/payments/999999/refund', admin, refund);
      const body = await expectCall(201, 'post', `/payments/${paymentId}/refund`, officerA, refund);
      expect(body.data).toMatchObject({ paymentId, amountTk: 20, status: 'SUCCEEDED', afterSettlement: true, requestedBy: officerA.id });
      const payment = await expectCall(200, 'get', `/payments/${paymentId}`, riderB);
      expect(payment.data).toMatchObject({ status: 'SUCCEEDED', refundedTk: 20 });
      expect(payment.data.refunds).toEqual([expect.objectContaining({ id: body.data.id, status: 'SUCCEEDED' })]);
      // After the drop-off the commission and the driver each give back their share (85% for the driver).
      const earnings = await expectCall(200, 'get', '/drivers/me/earnings', driver);
      expect(earnings.data.entries[0]).toMatchObject({ kind: 'REFUND_DUE', account: 'DRIVER_EARNINGS' });
      expect(Math.abs(Math.round(earnings.data.entries[0].amountTk * 100) + 1700)).toBeLessThanOrEqual(1); // in paisa
      expect((await expectCall(200, 'get', '/ledger/check', admin)).data.balanced).toBe(true);
    });

    it('POST /payments/refunds/:refundId/resolve: an admin records a refund bKash left unclear', async () => {
      // bKash does not answer: the refund stays PENDING until an admin checks the merchant portal.
      const silent = vi.spyOn(app.get<PaymentProvider>(PAYMENT_PROVIDER), 'refund').mockRejectedValueOnce(new Error('timeout'));
      const open = await expectCall(201, 'post', `/payments/${paymentId}/refund`, officerA, {
        amountTk: 5,
        reason: 'bKash did not answer',
      });
      silent.mockRestore();
      expect(open.data).toMatchObject({ status: 'PENDING', amountTk: 5 });
      const path = `/payments/refunds/${open.data.id}/resolve`;
      const found = { status: 'SUCCEEDED', refundTrxId: 'BFR7KXH2Q9', note: 'Merchant portal shows it paid' };
      await expectCall(403, 'post', path, officerA, found); // Admin only
      await expectCall(400, 'post', path, admin, { status: 'SUCCEEDED' }); // a note is needed
      await expectCall(404, 'post', '/payments/refunds/999999/resolve', admin, found);
      const body = await expectCall(200, 'post', path, admin, found);
      expect(body.data).toMatchObject({ id: open.data.id, status: 'SUCCEEDED', amountTk: 5 });
      await expectCall(409, 'post', path, admin, found); // already resolved
      expect((await expectCall(200, 'get', `/payments/${paymentId}`, riderB)).data).toMatchObject({ refundedTk: 25 });
      expect((await expectCall(200, 'get', '/ledger/check', admin)).data.balanced).toBe(true);
    });

    it('POST and GET /payments/reconciliations: the nightly check, run now for today', async () => {
      const today = new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10); // the Dhaka day
      await expectCall(403, 'post', '/payments/reconciliations', officerA, { date: today });
      await expectCall(400, 'post', '/payments/reconciliations', admin, { date: '07/12/2026' });
      const body = await expectCall(200, 'post', '/payments/reconciliations', admin, { date: today });
      expect(body.data).toMatchObject({ date: today, status: 'DONE', error: null });
      expect(body.data.paymentsChecked).toBeGreaterThanOrEqual(3);
      // Nothing wrong with this run's payments, and the gateway account adds up.
      const ours = [paymentId, ...duesPayments];
      expect(body.data.mismatches.filter((m: Body) => ours.includes(m.paymentId) || m.type === 'GATEWAY_BALANCE')).toEqual([]);
      const list = await expectCall(200, 'get', '/payments/reconciliations', officerA);
      expect(list.data.find((r: Body) => r.date === today)).toMatchObject({ status: 'DONE' });
      await expectCall(403, 'get', '/payments/reconciliations', riderA);
    });
  });

  // ------------------------------------------------------------------------------------------
  describe('Support: cases, strikes, appeals, the audit log and the request log (19 endpoints)', () => {
    it('POST /cases: anyone reports; OVERCHARGE needs the amount in Tk', async () => {
      const body = await expectCall(201, 'post', '/cases', riderA, {
        type: 'OVERCHARGE',
        description: 'The driver asked for Tk 300 instead of the locked fare',
        subjectId: driver.id,
        rideId: soloRideId,
        amountClaimedTk: 300,
      });
      expect(body.data).toMatchObject({ status: 'OPEN', reporter_id: riderA.id, subject_id: driver.id, amount_claimed_tk: 300 });
      expect(body.data).not.toHaveProperty('amount_claimed_paisa');
      caseId = body.data.id;

      await expectCall(400, 'post', '/cases', riderA, { type: 'OVERCHARGE', description: 'x', subjectId: driver.id });
      await expectCall(400, 'post', '/cases', riderA, { type: 'OVERCHARGE', description: 'x', subjectId: driver.id, amountClaimedTk: 0 });
      await expectCall(400, 'post', '/cases', riderA, { type: 'CONDUCT', description: 'x', amountClaimedTk: 10 });
      await expectCall(400, 'post', '/cases', riderA, { type: 'CONDUCT', description: 'x', subjectId: riderA.id });
      await expectCall(400, 'post', '/cases', riderA, { type: 'NOPE', description: 'x' });
      await expectCall(400, 'post', '/cases', riderA, { type: 'OTHER', description: 'x', notes: 'not a field' });
      await expectCall(400, 'post', '/cases', riderA); // no body at all: 400, not 500
      await expectCall(401, 'post', '/cases', null, { type: 'OTHER', description: 'x' });
    });

    it('GET /cases: the queue for Support and Admin', async () => {
      const body = await expectCall(200, 'get', '/cases?status=OPEN&limit=100', officerA);
      expect(body.data.some((c: Body) => c.id === caseId)).toBe(true);
      expect(body.data.every((c: Body) => c.status === 'OPEN')).toBe(true);
      await expectCall(200, 'get', '/cases', admin);
      await expectCall(403, 'get', '/cases', riderA);
      await expectCall(400, 'get', '/cases?status=LOST', officerA);
    });

    it('GET /cases/my: the problems I reported, newest first, and nobody else\'s', async () => {
      const mine = await expectCall(200, 'get', '/cases/my', riderA);
      expect(mine.data[0]).toMatchObject({ id: caseId, status: 'OPEN', reporter_id: riderA.id, evidence_count: 0 });
      expect(mine.data.every((c: Body) => c.reporter_id === riderA.id)).toBe(true);
      // The driver it is about does not see it here: only what they reported themselves.
      const theirs = await expectCall(200, 'get', '/cases/my', driver);
      expect(theirs.data.some((c: Body) => c.id === caseId)).toBe(false);
      expect((await expectCall(200, 'get', '/cases/my?limit=1', riderA)).data).toHaveLength(1);
      await expectCall(400, 'get', '/cases/my?limit=0', riderA);
      await expectCall(401, 'get', '/cases/my', null);
    });

    it('GET /cases/:id: the reporter or an officer', async () => {
      const body = await expectCall(200, 'get', `/cases/${caseId}`, riderA);
      expect(body.data.id).toBe(caseId);
      await expectCall(200, 'get', `/cases/${caseId}`, officerB);
      await expectCall(403, 'get', `/cases/${caseId}`, riderB);
      await expectCall(404, 'get', '/cases/999999', officerA);
    });

    it("GET /cases/:id/logs: the ride's story and the reporter's day, oldest first, whose each step is", async () => {
      await app.get(RequestLogsService).flush(); // rows are saved about a second after each request
      const body = await expectCall(200, 'get', `/cases/${caseId}/logs`, officerA);
      const rows: Body[] = body.data;
      const step = (action: string, status: number) =>
        rows.find((r) => r.action === action && r.status === status && r.ride_id === soloRideId);
      expect(step('Booked a ride', 201)).toMatchObject({ party: 'REPORTER', user_id: riderA.id, method: 'POST' });
      expect(step('Accepted the ride', 200)).toMatchObject({ party: 'SUBJECT', user_id: driver.id });
      expect(step('Accepted the ride', 409)).toMatchObject({ party: 'OTHER', user_id: otherDriver.id });
      expect(step('Picked up a rider with the PIN', 400)).toMatchObject({ party: 'SUBJECT', error_code: 'BAD_REQUEST' });
      expect(step('Dropped off a rider', 200)).toMatchObject({ party: 'SUBJECT' });
      expect(step('Reported a problem', 201)).toMatchObject({ party: 'REPORTER', path: '/api/v1/cases' });
      const times = rows.map((r) => new Date(r.created_at).getTime());
      expect(times).toEqual([...times].sort((a, b) => a - b));
      // Successful reads (the app polling the ride) only with all=true; failed ones always.
      expect(rows.every((r) => r.method !== 'GET' || r.status >= 400)).toBe(true);
      expect(rows.some((r) => r.method === 'GET' && r.status === 403 && r.user_id === riderB.id)).toBe(true);
      const all = await expectCall(200, 'get', `/cases/${caseId}/logs?all=true&limit=500`, officerA);
      expect(all.data.some((r: Body) => r.action === 'Looked at the ride' && r.status === 200)).toBe(true);
      expect(body.meta).toMatchObject({ case_id: caseId, ride_id: soloRideId, all: false, limit: 200 });

      await expectCall(403, 'get', `/cases/${caseId}/logs`, riderA); // not even the reporter
      await expectCall(404, 'get', '/cases/999999/logs', officerA);
      await expectCall(400, 'get', `/cases/${caseId}/logs?limit=501`, officerA);
      await expectCall(400, 'get', `/cases/${caseId}/logs?all=yes`, officerA);
    });

    it('PATCH /cases/:id: assign, review and uphold; a closed case is final', async () => {
      const review = await expectCall(200, 'patch', `/cases/${caseId}`, officerA, { assignedTo: officerA.id, status: 'UNDER_REVIEW' });
      expect(review.data).toMatchObject({ status: 'UNDER_REVIEW', assigned_to: officerA.id });
      await expectCall(403, 'patch', `/cases/${caseId}`, riderA, { status: 'UPHELD' });
      await expectCall(400, 'patch', `/cases/${caseId}`, officerA, { notes: 'not a field' });
      await expectCall(400, 'patch', `/cases/${caseId}`, officerA); // no body
      const upheld = await expectCall(200, 'patch', `/cases/${caseId}`, officerA, {
        status: 'UPHELD',
        resolution: 'The driver demanded more than the locked fare',
      });
      expect(upheld.data.status).toBe('UPHELD');
      expect(upheld.data.resolved_at).not.toBeNull();
      await expectCall(409, 'patch', `/cases/${caseId}`, officerA, { status: 'DISMISSED' });
    });

    it('DELETE /cases/:id: the reporter withdraws an open case', async () => {
      const open = await expectCall(201, 'post', '/cases', riderA, { type: 'OTHER', description: 'Left an umbrella in the car' });
      await expectCall(403, 'delete', `/cases/${open.data.id}`, riderB);
      const body = await expectCall(200, 'delete', `/cases/${open.data.id}`, riderA);
      expect(body.data.status).toBe('WITHDRAWN');
      await expectCall(409, 'delete', `/cases/${open.data.id}`, riderA);
      await expectCall(409, 'delete', `/cases/${caseId}`, officerA); // already UPHELD
    });

    it("POST /strikes: from an UPHELD case, against the case's subject", async () => {
      await expectCall(403, 'post', '/strikes', riderA, { caseId, userId: driver.id, reason: 'x' });
      await expectCall(409, 'post', '/strikes', officerA, { caseId, userId: riderB.id, reason: 'Not the subject' });
      await expectCall(400, 'post', '/strikes', officerA, { caseId, userId: driver.id, reason: 'x', notes: 'not a field' });
      await expectCall(400, 'post', '/strikes', officerA); // no body
      const body = await expectCall(201, 'post', '/strikes', officerA, { caseId, userId: driver.id, reason: 'Overcharged a rider' });
      expect(body.data).toMatchObject({ status: 'ACTIVE', user_id: driver.id, issued_by: officerA.id, case_id: caseId });
      strikeId = body.data.id;
      await expectCall(409, 'post', '/strikes', officerA, { caseId, userId: driver.id, reason: 'Twice' });
      await expectCall(400, 'post', '/strikes', officerA, { caseId, userId: driver.id });
    });

    it('GET /strikes: Support and Admin; filter by user and status', async () => {
      const body = await expectCall(200, 'get', `/strikes?userId=${driver.id}&status=ACTIVE`, officerB);
      expect(body.data.map((s: Body) => s.id)).toEqual([strikeId]);
      await expectCall(403, 'get', '/strikes', driver);
      await expectCall(400, 'get', '/strikes?status=GONE', officerB);
    });

    it('GET /strikes/:id: the struck user or an officer', async () => {
      const body = await expectCall(200, 'get', `/strikes/${strikeId}`, driver);
      expect(body.data.id).toBe(strikeId);
      await expectCall(403, 'get', `/strikes/${strikeId}`, riderB);
      await expectCall(404, 'get', '/strikes/999999', officerA);
    });

    it("PATCH /strikes/:id: change an ACTIVE strike's reason or expiry", async () => {
      const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
      const body = await expectCall(200, 'patch', `/strikes/${strikeId}`, officerA, {
        reason: 'Demanded Tk 300 against the locked fare',
        expiresAt,
      });
      expect(body.data.reason).toBe('Demanded Tk 300 against the locked fare');
      expect(new Date(body.data.expires_at).toISOString()).toBe(expiresAt);
      await expectCall(400, 'patch', `/strikes/${strikeId}`, officerA, { status: 'REVOKED' });
      await expectCall(400, 'patch', `/strikes/${strikeId}`, officerA, { expiresAt: '2020-01-01' });
      await expectCall(400, 'patch', `/strikes/${strikeId}`, officerA); // no body
      await expectCall(403, 'patch', `/strikes/${strikeId}`, driver, { reason: 'Mine now' });
    });

    it('POST /strikes/:id/appeals: the struck user appeals once', async () => {
      await expectCall(403, 'post', `/strikes/${strikeId}/appeals`, riderA, { statement: 'Not my strike' });
      await expectCall(400, 'post', `/strikes/${strikeId}/appeals`, driver, { statement: 'x', notes: 'not a field' });
      await expectCall(400, 'post', `/strikes/${strikeId}/appeals`, driver); // no body
      const body = await expectCall(201, 'post', `/strikes/${strikeId}/appeals`, driver, {
        statement: 'The rider agreed to pay the bridge toll on top of the fare',
      });
      expect(body.data).toMatchObject({ status: 'PENDING', strike_id: strikeId });
      appealId = body.data.id;
      await expectCall(409, 'post', `/strikes/${strikeId}/appeals`, driver, { statement: 'Again' });
      await expectCall(400, 'post', `/strikes/${strikeId}/appeals`, driver, {});
    });

    it('GET /strikes/my: my strikes with their appeal', async () => {
      const mine = await expectCall(200, 'get', '/strikes/my', driver);
      expect(mine.data).toHaveLength(1);
      expect(mine.data[0]).toMatchObject({
        id: strikeId, user_id: driver.id, status: 'ACTIVE', appeal: { id: appealId, status: 'PENDING' },
      });
      expect((await expectCall(200, 'get', '/strikes/my', riderA)).data).toEqual([]);
      await expectCall(401, 'get', '/strikes/my', null);
    });

    it('GET /appeals: the queue for Support and Admin, each with its strike', async () => {
      const body = await expectCall(200, 'get', '/appeals?status=PENDING&limit=100', officerB);
      expect(body.data.every((a: Body) => a.status === 'PENDING')).toBe(true);
      expect(body.data.find((a: Body) => a.id === appealId)).toMatchObject({
        strike_id: strikeId,
        // The officer who gave the strike may not decide the appeal: the page needs to know who that is.
        strike: { id: strikeId, user_id: driver.id, case_id: caseId, issued_by: officerA.id, status: 'ACTIVE' },
      });
      await expectCall(200, 'get', '/appeals', admin);
      await expectCall(403, 'get', '/appeals', driver);
      await expectCall(400, 'get', '/appeals?status=MAYBE', officerB);
      await expectCall(401, 'get', '/appeals', null);
    });

    it('PATCH /appeals/:id: another officer decides; accepting overturns the strike', async () => {
      await expectCall(403, 'patch', `/appeals/${appealId}`, officerA, { status: 'ACCEPTED', decisionReason: 'Own strike' });
      await expectCall(403, 'patch', `/appeals/${appealId}`, driver, { status: 'ACCEPTED', decisionReason: 'Mine' });
      await expectCall(400, 'patch', `/appeals/${appealId}`, officerB, { status: 'MAYBE', decisionReason: 'x' });
      await expectCall(400, 'patch', `/appeals/${appealId}`, officerB, { status: 'ACCEPTED', decisionReason: 'x', notes: 'not a field' });
      await expectCall(400, 'patch', `/appeals/${appealId}`, officerB); // no body
      const body = await expectCall(200, 'patch', `/appeals/${appealId}`, officerB, {
        status: 'ACCEPTED',
        decisionReason: 'The toll receipt was provided',
      });
      expect(body.data).toMatchObject({ status: 'ACCEPTED', decided_by: officerB.id });
      const strike = await expectCall(200, 'get', `/strikes/${strikeId}`, officerA);
      expect(strike.data.status).toBe('OVERTURNED');
      await expectCall(409, 'patch', `/appeals/${appealId}`, officerB, { status: 'REJECTED', decisionReason: 'x' });
      await expectCall(404, 'patch', '/appeals/999999', officerB, { status: 'REJECTED', decisionReason: 'x' });
    });

    it('DELETE /strikes/:id: revoke an ACTIVE strike', async () => {
      // A second upheld case and strike, this time against a co-rider.
      const report = await expectCall(201, 'post', '/cases', riderC, {
        type: 'CONDUCT', description: 'Rude to me during the shared ride', subjectId: riderB.id, rideId: sharedRideId,
      });
      await expectCall(200, 'patch', `/cases/${report.data.id}`, officerB, {
        assignedTo: officerB.id, status: 'UPHELD', resolution: 'Confirmed by the driver',
      });
      const strike = await expectCall(201, 'post', '/strikes', officerB, {
        caseId: report.data.id, userId: riderB.id, reason: 'Rude to a co-rider',
      });
      await expectCall(403, 'delete', `/strikes/${strike.data.id}`, riderB);
      const body = await expectCall(200, 'delete', `/strikes/${strike.data.id}`, officerA);
      expect(body.data.status).toBe('REVOKED');
      expect(body.data.revoked_at).not.toBeNull();
      await expectCall(409, 'delete', `/strikes/${strike.data.id}`, officerA);
      await expectCall(409, 'delete', `/strikes/${strikeId}`, officerA); // already OVERTURNED
    });

    it('GET /audit-logs: every support change, newest first, with cursor paging', async () => {
      const body = await expectCall(200, 'get', '/audit-logs?entity=strikes&limit=5', officerA);
      expect(body.data).toHaveLength(5);
      expect(body.data.every((e: Body) => e.entity === 'strikes')).toBe(true);
      const actions = (await expectCall(200, 'get', `/audit-logs?userId=${officerB.id}&limit=100`, admin)).data.map((e: Body) => e.action);
      expect(actions).toEqual(expect.arrayContaining(['APPEAL_DECIDED', 'STRIKE_OVERTURNED', 'STRIKE_ISSUED', 'CASE_UPDATED']));
      const last = body.data[body.data.length - 1].id;
      const older = await expectCall(200, 'get', `/audit-logs?cursor=${last}&limit=5`, officerA);
      expect(older.data.every((e: Body) => BigInt(e.id) < BigInt(last))).toBe(true);
      await expectCall(403, 'get', '/audit-logs', riderA);
      await expectCall(400, 'get', '/audit-logs?from=yesterday', officerA);
    });

    it('GET /audit-logs/:id: one entry with its old and new values', async () => {
      const [latest] = (await expectCall(200, 'get', `/audit-logs?entity=appeals&userId=${officerB.id}&limit=1`, officerA)).data;
      const body = await expectCall(200, 'get', `/audit-logs/${latest.id}`, admin);
      expect(body.data).toMatchObject({ id: latest.id, action: 'APPEAL_DECIDED' });
      expect(body.data.old_value.status).toBe('PENDING');
      expect(body.data.new_value.status).toBe('ACCEPTED');
      expect(body.data.request_id, 'the request-ID middleware fills it').toMatch(/^[0-9a-f-]{36}$/);
      await expectCall(400, 'get', '/audit-logs/abc', admin);
      await expectCall(404, 'get', '/audit-logs/99999999', admin);
      await expectCall(400, 'get', '/audit-logs/99999999999999999999', admin);
      await expectCall(403, 'get', `/audit-logs/${latest.id}`, driver);
    });

    it('GET /request-logs: every request; the reference code of an error finds it', async () => {
      // Every answer carries its request ID; an error answer also shows it as meta.requestId.
      const failed = await request(app.getHttpServer())
        .get('/api/v1/cases?status=LOST')
        .set('Authorization', `Bearer ${officerA.token}`);
      expect(failed.status).toBe(400);
      const reference: string = failed.body.meta.requestId;
      expect(failed.headers['x-request-id']).toBe(reference);

      await app.get(RequestLogsService).flush();
      const found = await expectCall(200, 'get', `/request-logs?requestId=${reference.slice(0, 8)}`, admin);
      expect(found.data).toContainEqual(
        expect.objectContaining({
          request_id: reference,
          user_id: officerA.id,
          action: 'Looked at the case queue',
          route: '/api/v1/cases',
          path: '/api/v1/cases', // never the query string
          status: 400,
          error_code: 'BAD_REQUEST',
        }),
      );

      const errors = await expectCall(200, 'get', `/request-logs?errors=true&userId=${officerA.id}&limit=5`, admin);
      expect(errors.data.length).toBeGreaterThan(0);
      expect(errors.data.every((r: Body) => r.status >= 400 && r.user_id === officerA.id)).toBe(true);
      const ride = await expectCall(200, 'get', `/request-logs?rideId=${soloRideId}&limit=100`, officerB);
      expect(ride.data.every((r: Body) => r.ride_id === soloRideId)).toBe(true);
      const last = ride.data[ride.data.length - 1].id;
      const older = await expectCall(200, 'get', `/request-logs?rideId=${soloRideId}&cursor=${last}`, officerB);
      expect(older.data.every((r: Body) => BigInt(r.id) < BigInt(last))).toBe(true);

      await expectCall(403, 'get', '/request-logs', riderA);
      await expectCall(400, 'get', '/request-logs?requestId=1b56', admin);
      await expectCall(400, 'get', '/request-logs?errors=yes', admin);
    });

    it("(flow) the web app's server names its visitor; nobody else can", async () => {
      const visitor = '203.0.113.7';
      const addressLoggedFor = async (secret: string) => {
        const { headers } = await call('get', '/rides/my', riderA, undefined, { 'X-Gateway-Secret': secret, 'X-Client-Ip': visitor });
        await app.get(RequestLogsService).flush();
        const [row] = await app
          .get(DataSource)
          .query('SELECT host(ip_address) AS ip FROM request_logs WHERE request_id = $1', [headers['x-request-id']]);
        return row.ip as string;
      };

      expect(await addressLoggedFor(GATEWAY_SECRET)).toBe(visitor);
      expect(await addressLoggedFor(randomUUID())).not.toBe(visitor);
    });
  });

  // ------------------------------------------------------------------------------------------
  describe('Driver heartbeat (FR-DR-3)', () => {
    it('(heartbeat) a driver whose location stops arriving goes offline', async () => {
      const silent = await signUp('DRIVER', 'E2E Silent Driver');
      await expectCall(200, 'patch', `/drivers/${silent.id}/verify`, admin, { verification: 'VERIFIED' });
      await expectCall(200, 'patch', '/drivers/me/status', silent, { status: 'ONLINE' });
      // The app's own sweep with a 5-minute limit. Only this driver is made silent (by moving their
      // clock back), so the drivers of the suites running alongside stay online.
      const sweeper = new DriverHeartbeatService(app.get(DataSource), app.get(AuditLogsService), {
        get: () => 300,
      } as unknown as ConfigService);
      expect(await sweeper.sweep()).not.toContain(silent.id); // just went online: the clock starts now

      await app.get(DataSource).transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`); // set_updated_at would undo it
        await m.query(
          `UPDATE driver_profiles SET updated_at = now() - interval '10 minutes', last_location_at = NULL WHERE user_id = $1`,
          [silent.id],
        );
      });
      expect(await sweeper.sweep()).toContain(silent.id);
      expect((await expectCall(200, 'get', '/drivers/me', silent)).data.status).toBe('OFFLINE');
      const entries = (await expectCall(200, 'get', '/audit-logs?entity=driver_profiles&limit=20', admin)).data;
      const offline = entries.find((e: Body) => e.action === 'DRIVER_AUTO_OFFLINE' && e.entity_id === String(silent.id));
      expect(offline).toMatchObject({ user_id: null, new_value: { status: 'OFFLINE' } });
    });
  });
});
