import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

/**
 * Like seat-concurrency-50, for money (README §14, NFR-04): 50 requests at once on one payment.
 * - 50 "pay" presses for one seat start one payment;
 * - 50 confirms of one payment record exactly one ledger transfer;
 * - 50 refunds of Tk 5 on a Tk 100 payment refund exactly Tk 100, never more.
 *
 * It creates its own driver, vehicle, ride and rider, so run it against a test database
 * (DB_NAME=bhorsha_test), not your dev data. PAYMENT_PROVIDER=fake.
 */

// vi.hoisted runs this before the imports above. ConfigModule reads the environment when AppModule
// is imported, so a value set in beforeAll comes too late for a variable that is already set (CI
// sets ALLOW_X_USER_ID=false).
vi.hoisted(() => {
  process.env.ALLOW_X_USER_ID = 'true';
  process.env.PAYMENT_PROVIDER = 'fake';
});

describe('Payment concurrency: 50 parallel requests on one payment (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  let adminId: number;
  let riderId: number;
  let rideId: number;
  let seatId: number;
  let paymentId: number;

  const post = (path: string, userId: number, body: object = {}) =>
    request(app.getHttpServer())
      .post(`/api/v1${path}`)
      .set('x-user-id', String(userId))
      .set('Idempotency-Key', randomUUID())
      .send(body);

  /** Fires the same request 50 times at once and counts the answers by status. */
  async function fifty(send: () => request.Test) {
    const started = Date.now();
    const responses = await Promise.all(Array.from({ length: 50 }, send));
    const byStatus: Record<number, number> = {};
    for (const res of responses) {
      byStatus[res.status] = (byStatus[res.status] ?? 0) + 1;
    }
    console.log(`50 parallel requests took ${Date.now() - started} ms:`, byStatus);
    return { responses, byStatus };
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ logger: ['error'] });
    configureApp(app);
    await app.init();
    await app.listen(0); // one listening server for all 50 requests (supertest would start one each)
    db = moduleFixture.get(DataSource);

    const run = String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
    const one = async (sql: string, params: unknown[] = []) => ((await db.query(sql, params)) as { id: number }[])[0];
    adminId = (await one(`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1`)).id;
    const driverId = (
      await one(
        `INSERT INTO users (full_name, phone, password_hash, role) VALUES ('Pay Concurrency Driver', $1, 'x', 'DRIVER') RETURNING id`,
        [`+88015${run}01`],
      )
    ).id;
    await db.query(
      `INSERT INTO driver_profiles (user_id, licence_no, verification, reviewed_by, reviewed_at)
       VALUES ($1, $2, 'VERIFIED', $3, now())`,
      [driverId, `PAYCONC-${run}`, adminId],
    );
    const vehicleId = (
      await one(`INSERT INTO vehicles (driver_id, type, reg_no, seats) VALUES ($1, 'CNG', $2, 2) RETURNING id`, [
        driverId,
        `PAYCONC-${run}`,
      ])
    ).id;
    rideId = (
      await one(
        `INSERT INTO rides (vehicle_type, is_shared, seats_total, seats_free, status, driver_id, vehicle_id, accepted_at)
         VALUES ('CNG', true, 2, 1, 'ACCEPTED', $1, $2, now()) RETURNING id`,
        [driverId, vehicleId],
      )
    ).id;
    riderId = (
      await one(
        `INSERT INTO users (full_name, phone, password_hash, role) VALUES ('Pay Concurrency Rider', $1, 'x', 'RIDER') RETURNING id`,
        [`+88015${run}02`],
      )
    ).id;
    seatId = (
      await one(
        `INSERT INTO ride_passengers (ride_id, rider_id, seats, pickup_lat, pickup_lng, drop_lat, drop_lng,
                                      distance_m, locked_fare_paisa, ceiling_paisa, pricing_snapshot, pickup_pin)
         VALUES ($1, $2, 1, 23.7925, 90.4078, 23.7915, 90.4150, 3500, 10000, 10000, '{}'::jsonb, '1234') RETURNING id`,
        [rideId, riderId],
      )
    ).id;
  }, 60_000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('starts one payment when the rider presses pay 50 times at once', async () => {
    const { responses, byStatus } = await fifty(() => post(`/rides/${rideId}/payment`, riderId));
    // Each request either gets the payment or is told one is already open; never a 500.
    expect((byStatus[201] ?? 0) + (byStatus[409] ?? 0)).toBe(50);
    const ids = new Set(responses.filter((res) => res.status === 201).map((res) => res.body.data.id));
    expect(ids.size).toBe(1);
    const [{ count }] = await db.query(
      'SELECT count(*)::int AS count FROM payment_intents WHERE ride_passenger_id = $1',
      [seatId],
    );
    expect(count).toBe(1);
    paymentId = [...ids][0];
  }, 60_000);

  it('records exactly one transfer for 50 parallel confirms of the same payment', async () => {
    const [{ checkout_url: checkoutUrl }] = await db.query('SELECT checkout_url FROM payment_intents WHERE id = $1', [
      paymentId,
    ]);
    await request(app.getHttpServer()).get(new URL(checkoutUrl).pathname); // the rider approves

    const { responses, byStatus } = await fifty(() => post(`/payments/${paymentId}/confirm`, riderId, { status: 'success' }));
    expect(byStatus[200]).toBe(50);
    expect(responses.every((res) => res.body.data.status === 'SUCCEEDED')).toBe(true);
    const [transfers] = await db.query(
      `SELECT count(*)::int AS transfers,
              (SELECT count(*)::int FROM ledger_entries e JOIN ledger_transfers t ON t.id = e.transfer_id
                WHERE t.business_key = $1) AS entries
         FROM ledger_transfers WHERE business_key = $1`,
      [`payment:${paymentId}`],
    );
    expect(transfers).toEqual({ transfers: 1, entries: 2 });
  }, 60_000);

  it('refunds exactly what was paid when 50 refunds of Tk 5 race on a Tk 100 payment', async () => {
    const { byStatus } = await fifty(() =>
      post(`/payments/${paymentId}/refund`, adminId, { amountTk: 5, reason: 'Concurrency test refund' }),
    );
    expect(byStatus[201]).toBe(20);
    expect(byStatus[409]).toBe(30);
    const [state] = await db.query(
      `SELECT i.status, i.refunded_paisa,
              (SELECT coalesce(sum(amount_paisa), 0)::int FROM payment_refunds
                WHERE payment_intent_id = i.id AND status = 'SUCCEEDED') AS refunds_paid,
              (SELECT count(*)::int FROM ledger_transfers WHERE payment_intent_id = i.id) AS transfers
         FROM payment_intents i WHERE i.id = $1`,
      [paymentId],
    );
    // One payment transfer, then for each refund: owed, then paid.
    expect(state).toEqual({ status: 'REFUNDED', refunded_paisa: 10_000, refunds_paid: 10_000, transfers: 41 });
    const check = await request(app.getHttpServer()).get('/api/v1/ledger/check').set('x-user-id', String(adminId));
    expect(check.body.data).toMatchObject({ balanced: true, unbalanced: [] });
  }, 60_000);
});
