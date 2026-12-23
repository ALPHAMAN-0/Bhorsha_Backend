import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { SMS_PROVIDER, type SmsProvider } from '../src/modules/notify/sms.provider.js';

/**
 * Automatic suspension (S7, FR-TS-3): 3 counted strikes suspend a user for 7 days, a strike under
 * appeal does not count, an accepted appeal or a revoked strike lifts the suspension. Needs the
 * database and Mailpit like all-endpoints.e2e-spec.ts; every account here is created fresh.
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

describe('Suspensions (S7)', () => {
  let admin: Who;
  let officerA: Who;
  let officerB: Who;
  let reporter: Who;
  let subject: Who;
  const strikeIds: number[] = [];

  const booking = {
    origin: 'E2E pickup',
    destination: 'E2E drop-off',
    vehicle_type: 'CAR',
    is_shared: false,
    origin_lat: 23.7808,
    origin_lng: 90.4067,
    dest_lat: 23.8103,
    dest_lng: 90.4125,
    distance_km: 6.5,
  };

  /** A new UPHELD case against the subject, then a strike from it. */
  async function strike(): Promise<number> {
    const report = await expectCall(201, 'post', '/cases', reporter, {
      type: 'CONDUCT',
      description: 'Rude during the ride',
      subjectId: subject.id,
    });
    await expectCall(200, 'patch', `/cases/${report.data.id}`, officerB, {
      assignedTo: officerB.id,
      status: 'UPHELD',
      resolution: 'Confirmed',
    });
    const made = await expectCall(201, 'post', '/strikes', officerA, {
      caseId: report.data.id,
      userId: subject.id,
      reason: 'Rude during the ride',
    });
    return made.data.id;
  }

  const mine = async () => (await expectCall(200, 'get', '/users/me/suspensions', subject)).data;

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
    const makeOfficer = async (fullName: string) => {
      const phone = newPhone();
      await expectCall(201, 'post', '/users', admin, { fullName, phone, password: PASSWORD, role: 'SUPPORT' });
      return login(phone);
    };
    officerA = await makeOfficer('E2E S7 Officer A');
    officerB = await makeOfficer('E2E S7 Officer B');
    reporter = await signUpRider('E2E S7 Reporter');
    subject = await signUpRider('E2E S7 Subject');
  }, 60_000);

  afterAll(async () => {
    if (app) await app.close();
  });

  it('two strikes do not suspend', async () => {
    strikeIds.push(await strike(), await strike());
    expect(await mine()).toEqual([]);
    expect((await call('post', '/rides', subject, booking)).status).not.toBe(403);
  });

  it('the 3rd strike suspends for 7 days; booking is refused, reading and login still work', async () => {
    strikeIds.push(await strike());
    const [suspension] = await mine();
    expect(suspension).toMatchObject({ active: true, strikeCount: 3, liftedAt: null, strikeIds: strikeIds });
    expect(new Date(suspension.endsAt).getTime() - new Date(suspension.startsAt).getTime()).toBe(7 * 86_400_000);

    const refused = await expectCall(403, 'post', '/rides', subject, booking);
    expect(refused.error.message).toContain('suspended until');
    await expectCall(200, 'get', '/rides/my', subject);
    await expectCall(200, 'get', `/strikes/${strikeIds[0]}`, subject);
    await login(subject.phone!);
  });

  it('a 4th strike during the suspension starts no second one', async () => {
    strikeIds.push(await strike());
    expect(await mine()).toHaveLength(1);
  });

  it('GET /users/:id/suspensions: Support and Admin only, with a valid id and page', async () => {
    const body = await expectCall(200, 'get', `/users/${subject.id}/suspensions?page=1&limit=5`, officerA);
    expect(body.data).toHaveLength(1);
    expect(body.meta).toMatchObject({ page: 1, limit: 5, total: 1 });
    await expectCall(200, 'get', `/users/${subject.id}/suspensions`, admin);
    await expectCall(403, 'get', `/users/${subject.id}/suspensions`, reporter);
    await expectCall(403, 'get', `/users/${subject.id}/suspensions`, subject);
    await expectCall(400, 'get', '/users/abc/suspensions', officerA);
    await expectCall(400, 'get', '/users/0/suspensions', officerA);
    await expectCall(400, 'get', `/users/${subject.id}/suspensions?limit=500`, officerA);
    await expectCall(401, 'get', `/users/${subject.id}/suspensions`, null);
    await expectCall(401, 'get', '/users/me/suspensions', null);
  });

  it('filing an appeal keeps the suspension; an accepted appeal under 3 strikes lifts it', async () => {
    // 4 strikes: appeal two, so one counted strike is left.
    for (const id of [strikeIds[0], strikeIds[1]]) {
      const filed = await expectCall(201, 'post', `/strikes/${id}/appeals`, subject, { statement: 'It was not me' });
      expect((await mine())[0]).toMatchObject({ active: true, liftedAt: null });
      if (id === strikeIds[1]) {
        const decided = await expectCall(200, 'patch', `/appeals/${filed.data.id}`, officerB, {
          status: 'ACCEPTED',
          decisionReason: 'Wrong person',
        });
        expect(decided.data.status).toBe('ACCEPTED');
      }
    }
    // Strike 0 is pending, strike 1 overturned: strikes 2 and 3 count, so under 3: lifted.
    const [suspension] = await mine();
    expect(suspension).toMatchObject({ active: false, liftedReason: 'APPEAL_ACCEPTED' });
    expect((await call('post', '/rides', subject, booking)).status).not.toBe(403);
  });

  it('DELETE /strikes/:id: revoking a strike below 3 lifts a suspension too', async () => {
    // A new strike suspends again once 3 counted strikes are free of any live suspension.
    strikeIds.push(await strike());
    // Strikes 2, 3 and the new one count (strike 0 is under appeal); 2 and 3 were freed by the lift.
    const body = await expectCall(200, 'get', '/users/me/suspensions', subject);
    expect(body.data).toHaveLength(2);
    expect(body.data[0]).toMatchObject({ active: true, liftedAt: null });
    // Revoking one of them brings the user under 3 and lifts it, with the revoke as the reason.
    await expectCall(200, 'delete', `/strikes/${strikeIds.at(-1)}`, officerA);
    expect((await mine())[0]).toMatchObject({ active: false, liftedReason: 'STRIKE_REVOKED' });
  });

  it('an Admin who frees the account ends the suspension too', async () => {
    strikeIds.push(await strike());
    expect((await mine())[0]).toMatchObject({ active: true });
    await expectCall(200, 'patch', `/users/${subject.id}`, admin, { suspendedUntil: null });
    expect((await mine())[0]).toMatchObject({ active: false, liftedAt: null });
    expect((await call('post', '/rides', subject, booking)).status).not.toBe(403);
  });
});
