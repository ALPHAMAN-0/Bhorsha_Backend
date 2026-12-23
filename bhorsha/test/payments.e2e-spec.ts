import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PaymentReconciliationService } from '../src/modules/ledger/payment-reconciliation.service.js';
import type { IntentRow } from '../src/modules/ledger/payment-views.js';
import { PaymentPurpose } from '../src/modules/ledger/entities/payment-intent.entity.js';
import { PaymentsService } from '../src/modules/ledger/payments.service.js';
import { FakePaymentProvider } from '../src/modules/ledger/providers/fake.provider.js';
import { PAYMENT_PROVIDER } from '../src/modules/ledger/providers/payment-provider.js';
import { SeatRefundService } from '../src/modules/trips/seat-refund.service.js';

/**
 * Payments end to end with PAYMENT_PROVIDER=fake (README §14, FR-PA-1,4,5): a fare paid by bKash
 * before the ride, refunds, dues, and what happens when the provider says no, or says yes too
 * late. Every story gets its own driver, CNG and ride, made in SQL; every payment goes through
 * the API (x-user-id, ALLOW_X_USER_ID) and is checked in the ledger.
 *
 * Run it against a test database (DB_NAME=bhorsha_test or the throwaway one in
 * doc/API-TESTING.md), not your dev data: it adds rows on every run.
 */

// vi.hoisted runs this before the imports above. ConfigModule reads the environment when AppModule
// is imported, so a value set in beforeAll comes too late for a variable that is already set (CI
// sets ALLOW_X_USER_ID=false, a .env may set the others).
vi.hoisted(() => {
  process.env.ALLOW_X_USER_ID = 'true';
  process.env.PAYMENT_PROVIDER = 'fake';
  // Low, so one cash fare puts a driver over it.
  process.env.DRIVER_DUES_LIMIT_TK = '50';
});

type Method = 'get' | 'post' | 'patch';
// Response bodies are checked field by field; `any` keeps those checks short.
type Body = any;

const FARE = 25_000; // Tk 250, in paisa
const PIN = '1234';

describe('Payments (e2e)', { timeout: 30_000 }, () => {
  let app: INestApplication<App>;
  let db: DataSource;
  let fake: FakePaymentProvider;
  let adminId: number;
  const run = String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
  let people = 0;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ logger: ['error'] });
    configureApp(app);
    await app.init();
    db = moduleFixture.get(DataSource);
    fake = moduleFixture.get(PAYMENT_PROVIDER);
    expect(fake).toBeInstanceOf(FakePaymentProvider);
    [{ id: adminId }] = await db.query(`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1`);
  }, 60_000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  // ----------------------------------------------------------------------------- helpers

  async function person(role: 'RIDER' | 'DRIVER'): Promise<number> {
    people += 1;
    const [{ id }] = await db.query(
      `INSERT INTO users (full_name, phone, password_hash, role) VALUES ($1, $2, 'x', $3) RETURNING id`,
      [`Payments ${role} ${people}`, `+88016${run}${String(people).padStart(2, '0')}`, role],
    );
    return id;
  }

  /** A verified driver with a CNG, on an ACCEPTED ride with one rider whose PIN is 1234. */
  async function rideWithRider(farePaisa = FARE) {
    const driverId = await person('DRIVER');
    await db.query(
      `INSERT INTO driver_profiles (user_id, licence_no, verification, reviewed_by, reviewed_at)
       VALUES ($1, $2, 'VERIFIED', $3, now())`,
      [driverId, `PAY-${run}-${driverId}`, adminId],
    );
    const [{ id: vehicleId }] = await db.query(
      `INSERT INTO vehicles (driver_id, type, reg_no, seats) VALUES ($1, 'CNG', $2, 2) RETURNING id`,
      [driverId, `PAY-${run}-${driverId}`],
    );
    const [{ id: rideId }] = await db.query(
      `INSERT INTO rides (vehicle_type, is_shared, seats_total, seats_free, status, driver_id, vehicle_id, accepted_at)
       VALUES ('CNG', true, 2, 1, 'ACCEPTED', $1, $2, now()) RETURNING id`,
      [driverId, vehicleId],
    );
    const riderId = await person('RIDER');
    const [{ id: seatId }] = await db.query(
      `INSERT INTO ride_passengers (ride_id, rider_id, seats, pickup_lat, pickup_lng, drop_lat, drop_lng,
                                    distance_m, locked_fare_paisa, ceiling_paisa, pricing_snapshot, pickup_pin)
       VALUES ($1, $2, 1, 23.7925, 90.4078, 23.7915, 90.4150, 3500, $3, $3, '{}'::jsonb, $4) RETURNING id`,
      [rideId, riderId, farePaisa, PIN],
    );
    return { driverId, riderId, rideId, seatId };
  }

  function call(method: Method, path: string, userId: number | null, body?: object, headers: Record<string, string> = {}) {
    let req = request(app.getHttpServer())[method](`/api/v1${path}`);
    if (userId !== null) {
      req = req.set('x-user-id', String(userId));
    }
    if (method !== 'get' && !('Idempotency-Key' in headers)) {
      req = req.set('Idempotency-Key', randomUUID());
    }
    for (const [name, value] of Object.entries(headers)) {
      req = req.set(name, value);
    }
    return body === undefined ? req : req.send(body);
  }

  async function expectCall(status: number, method: Method, path: string, userId: number | null, body?: object): Promise<Body> {
    const res = await call(method, path, userId, body);
    expect(res.status, `${method.toUpperCase()} ${path} -> ${JSON.stringify(res.body)}`).toBe(status);
    return res.body.data;
  }

  /** The payer on the fake checkout page: approves (or cancels) and is sent back. */
  const visitCheckout = (checkoutUrl: string, outcome = 'success') =>
    request(app.getHttpServer()).get(`${new URL(checkoutUrl).pathname}?outcome=${outcome}`);

  /** Starts paying the seat's fare, approves it at the checkout, and confirms. */
  async function pay(riderId: number, rideId: number): Promise<Body> {
    const started = await expectCall(201, 'post', `/rides/${rideId}/payment`, riderId);
    await visitCheckout(started.checkoutUrl);
    return expectCall(200, 'post', `/payments/${started.id}/confirm`, riderId, { status: 'success' });
  }

  /**
   * Arrive, pick up with the PIN, drop off: returns the drop-off. The answer can get lost on the way,
   * so whatever way the seat was paid, the ride must tell the driver and the rider the same amounts.
   */
  async function rideToTheEnd(ride: { driverId: number; rideId: number; seatId: number }): Promise<Body> {
    await expectCall(200, 'post', `/rides/${ride.rideId}/arrive`, ride.driverId);
    await expectCall(200, 'post', `/rides/${ride.rideId}/passengers/${ride.seatId}/pickup`, ride.driverId, { pin: PIN });
    const dropOff = await expectCall(200, 'post', `/rides/${ride.rideId}/passengers/${ride.seatId}/dropoff`, ride.driverId);
    const [{ rider_id: riderId }] = await db.query('SELECT rider_id FROM ride_passengers WHERE id = $1', [ride.seatId]);
    for (const viewer of [ride.driverId, riderId]) {
      const { passengers } = await expectCall(200, 'get', `/rides/${ride.rideId}`, viewer);
      expect(passengers.find((p: Body) => p.id === ride.seatId).payment).toEqual({
        cash_bdt: dropOff.payment.cashToCollectTk,
        bkash_bdt: dropOff.payment.paidByBkashTk,
        credit_used_bdt: dropOff.payment.creditUsedTk,
        fees_bdt: dropOff.payment.feesCollectedTk,
      });
    }
    return dropOff;
  }

  /** What a payment still holds in FARES_HELD, in paisa. */
  async function held(intentId: number): Promise<number> {
    const [{ sum }] = await db.query(
      `SELECT coalesce(sum(e.amount_paisa), 0)::int AS sum
         FROM ledger_transfers t
         JOIN ledger_entries e ON e.transfer_id = t.id
         JOIN ledger_accounts a ON a.id = e.account_id
        WHERE t.payment_intent_id = $1 AND a.kind = 'FARES_HELD'`,
      [intentId],
    );
    return 0 - sum; // never -0
  }

  async function balance(kind: string, ownerId: number): Promise<number> {
    const [{ sum }] = await db.query(
      `SELECT coalesce(sum(e.amount_paisa), 0)::int AS sum
         FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
        WHERE a.kind = $1 AND a.owner_user_id = $2`,
      [kind, ownerId],
    );
    return sum;
  }

  async function transferKinds(intentId: number): Promise<string[]> {
    const rows: { business_key: string }[] = await db.query(
      'SELECT business_key FROM ledger_transfers WHERE payment_intent_id = $1 ORDER BY id',
      [intentId],
    );
    return rows.map((row) => row.business_key.replace(/:\d+$/, ''));
  }

  async function booksBalance() {
    const check = await expectCall(200, 'get', '/ledger/check', adminId);
    expect(check).toMatchObject({ balanced: true, unbalanced: [] });
  }

  /** Refunds run after the request that caused them: wait until the payment shows it. */
  async function waitForStatus(intentId: number, userId: number, status: string): Promise<Body> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const payment = await expectCall(200, 'get', `/payments/${intentId}`, userId);
      if (payment.status === status) {
        return payment;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Payment ${intentId} never became ${status}`);
  }

  // ------------------------------------------------------------------------------- stories

  it('cash ride: the drop-off records the commission in the driver dues', async () => {
    const ride = await rideWithRider();
    const dropOff = await rideToTheEnd(ride);
    expect(dropOff.payment).toMatchObject({ method: 'CASH', cashToCollectTk: 250, commissionTk: 37.5, paidByBkashTk: 0 });
    expect(await balance('DRIVER_DUES', ride.driverId)).toBe(3750);
    await booksBalance();
  });

  it('bKash ride: pay, confirm, drop-off moves the fare from FARES_HELD to the driver', async () => {
    const ride = await rideWithRider();
    const payment = await pay(ride.riderId, ride.rideId);
    expect(payment).toMatchObject({ status: 'SUCCEEDED', amountTk: 250 });
    expect(await held(payment.id)).toBe(FARE);

    const dropOff = await rideToTheEnd(ride);
    expect(dropOff.payment).toMatchObject({ method: 'BKASH', paidByBkashTk: 250, cashToCollectTk: 0, commissionTk: 37.5 });
    expect(await held(payment.id)).toBe(0);
    expect(await balance('DRIVER_EARNINGS', ride.driverId)).toBe(-21_250); // a credit: the platform owes it
    expect(await balance('DRIVER_DUES', ride.driverId)).toBe(0);
    expect(await transferKinds(payment.id)).toEqual(['payment', 'fare-paid']);
    await booksBalance();
  });

  it('the same Idempotency-Key twice starts only one payment', async () => {
    const ride = await rideWithRider();
    const key = { 'Idempotency-Key': randomUUID() };
    const first = await call('post', `/rides/${ride.rideId}/payment`, ride.riderId, undefined, key);
    const retry = await call('post', `/rides/${ride.rideId}/payment`, ride.riderId, undefined, key);
    expect([first.status, retry.status]).toEqual([201, 201]);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body.data.id).toBe(first.body.data.id);
    // A new key while that payment is open: still the same checkout, not a second payment.
    expect((await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId)).id).toBe(first.body.data.id);
    const [{ count }] = await db.query(
      'SELECT count(*)::int AS count FROM payment_intents WHERE ride_passenger_id = $1',
      [ride.seatId],
    );
    expect(count).toBe(1);
  });

  it('cancelling before pickup refunds a paid seat', async () => {
    const ride = await rideWithRider();
    const payment = await pay(ride.riderId, ride.rideId);
    await expectCall(201, 'post', `/rides/${ride.rideId}/cancel`, ride.riderId);

    const refunded = await waitForStatus(payment.id, ride.riderId, 'REFUNDED');
    expect(refunded).toMatchObject({ refundedTk: 250 });
    expect(refunded.refunds).toEqual([
      expect.objectContaining({
        amountTk: 250,
        status: 'SUCCEEDED',
        afterSettlement: false,
        requestedBy: null,
        reason: 'The seat was cancelled before the trip',
      }),
    ]);
    expect(await held(payment.id)).toBe(0);
    expect(await transferKinds(payment.id)).toEqual(['payment', 'refund-due', 'refund-paid']);
    await booksBalance();
  });

  /** Moves the clock for the test: the driver accepted this long ago, and the rider booked before that. */
  async function acceptedMinutesAgo(ride: { rideId: number; seatId: number }, minutes: number) {
    await db.query(`UPDATE rides SET accepted_at = now() - $2::interval WHERE id = $1`, [ride.rideId, `${minutes} minutes`]);
    await db.query(`UPDATE ride_passengers SET created_at = now() - $2::interval WHERE id = $1`, [ride.seatId, `${minutes + 1} minutes`]);
  }

  it('cancelling a paid seat after the free window takes the fee from the held fare and refunds the rest', async () => {
    const ride = await rideWithRider();
    const payment = await pay(ride.riderId, ride.rideId);
    await acceptedMinutesAgo(ride, 5);

    const cancelled = await expectCall(201, 'post', `/rides/${ride.rideId}/cancel`, ride.riderId);
    expect(cancelled.cancellation).toMatchObject({ fee_charged: true, fee_bdt: 30, taken_from: 'HELD' });

    const refunded = await waitForStatus(payment.id, ride.riderId, 'SUCCEEDED'); // 220 of 250 goes back, so not REFUNDED
    for (let attempt = 0; attempt < 50 && refunded.refundedTk !== 220; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      Object.assign(refunded, await expectCall(200, 'get', `/payments/${payment.id}`, ride.riderId));
    }
    expect(refunded.refundedTk).toBe(220);
    expect(await held(payment.id)).toBe(0);
    expect(await balance('DRIVER_EARNINGS', ride.driverId)).toBe(-3000);
    expect(await balance('RIDER_DUES', ride.riderId)).toBe(0);
    await booksBalance();
  });

  it('cancelling a cash seat after the free window makes the fee rider dues, collected with the next cash fare', async () => {
    const ride = await rideWithRider();
    await acceptedMinutesAgo(ride, 5);
    await expectCall(201, 'post', `/rides/${ride.rideId}/cancel`, ride.riderId);
    expect(await balance('RIDER_DUES', ride.riderId)).toBe(3000);
    expect(await balance('DRIVER_EARNINGS', ride.driverId)).toBe(-3000);

    // The same rider's next cash fare, on another driver's ride, collects the fee.
    const next = await rideWithRider();
    await db.query('UPDATE ride_passengers SET rider_id = $2 WHERE id = $1', [next.seatId, ride.riderId]);
    const dropOff = await rideToTheEnd(next);
    expect(dropOff.payment).toMatchObject({ method: 'CASH', feesCollectedTk: 30, cashToCollectTk: 280 });
    expect(await balance('RIDER_DUES', ride.riderId)).toBe(0);
    await booksBalance();
  });

  it('cancelling within the free window costs nothing, and the paid seat is refunded in full', async () => {
    const ride = await rideWithRider();
    const payment = await pay(ride.riderId, ride.rideId);

    const cancelled = await expectCall(201, 'post', `/rides/${ride.rideId}/cancel`, ride.riderId);
    expect(cancelled.cancellation).toMatchObject({ fee_charged: false, reason: 'WITHIN_FREE_WINDOW' });

    await waitForStatus(payment.id, ride.riderId, 'REFUNDED');
    expect(await balance('DRIVER_EARNINGS', ride.driverId)).toBe(0);
    await booksBalance();
  });

  it('a seat cancelled while its payment was still open is refunded once the payment goes through', async () => {
    const ride = await rideWithRider();
    const started = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
    await expectCall(201, 'post', `/rides/${ride.rideId}/cancel`, ride.riderId); // nothing paid yet
    await visitCheckout(started.checkoutUrl);
    const paid = await expectCall(200, 'post', `/payments/${started.id}/confirm`, ride.riderId, { status: 'success' });
    expect(paid.status).toBe('SUCCEEDED'); // bKash took it: it is recorded, then given back

    expect(await app.get(SeatRefundService).check()).toBeGreaterThanOrEqual(1);
    const refunded = await expectCall(200, 'get', `/payments/${started.id}`, ride.riderId);
    expect(refunded).toMatchObject({ status: 'REFUNDED', refundedTk: 250 });
    expect(await held(started.id)).toBe(0);
  });

  it('a driver above the dues limit cannot go online until they settle by bKash', async () => {
    const ride = await rideWithRider(40_000); // a Tk 400 cash fare: Tk 60 commission, above the Tk 50 limit
    await rideToTheEnd(ride);
    const refused = await call('patch', '/drivers/me/status', ride.driverId, { status: 'ONLINE' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toContain('settle your dues');

    const dues = await expectCall(201, 'post', '/drivers/me/dues/settle', ride.driverId, {});
    expect(dues).toMatchObject({ purpose: 'DRIVER_DUES', amountTk: 60, status: 'PENDING' });
    await visitCheckout(dues.checkoutUrl);
    await expectCall(200, 'post', `/payments/${dues.id}/confirm`, ride.driverId, { status: 'success' });
    expect(await balance('DRIVER_DUES', ride.driverId)).toBe(0);
    await expectCall(200, 'patch', '/drivers/me/status', ride.driverId, { status: 'ONLINE' });
    await expectCall(200, 'patch', '/drivers/me/status', ride.driverId, { status: 'OFFLINE' });
    await booksBalance();
  });

  it('a payment the provider declines records nothing; the rider can try again', async () => {
    const ride = await rideWithRider();
    fake.failNext();
    const started = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
    await visitCheckout(started.checkoutUrl);
    const declined = await expectCall(200, 'post', `/payments/${started.id}/confirm`, ride.riderId, { status: 'success' });
    expect(declined).toMatchObject({ status: 'FAILED', providerTrxId: null });
    expect(await transferKinds(started.id)).toEqual([]);

    const cancelled = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
    expect(cancelled.id).not.toBe(started.id);
    await visitCheckout(cancelled.checkoutUrl, 'cancel');
    expect((await expectCall(200, 'post', `/payments/${cancelled.id}/confirm`, ride.riderId, { status: 'cancel' })).status).toBe(
      'FAILED',
    );

    const paid = await pay(ride.riderId, ride.rideId);
    expect(paid.status).toBe('SUCCEEDED');
    expect(await held(paid.id)).toBe(FARE);
  });

  it('a payment that goes through after the driver took cash is given back', async () => {
    const ride = await rideWithRider();
    const started = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
    const dropOff = await rideToTheEnd(ride); // the payment is still open: the driver takes cash
    expect(dropOff.payment).toMatchObject({ method: 'CASH', cashToCollectTk: 250 });

    await visitCheckout(started.checkoutUrl);
    const late = await expectCall(200, 'post', `/payments/${started.id}/confirm`, ride.riderId, { status: 'success' });
    expect(late).toMatchObject({ status: 'REFUNDED', refundedTk: 250 });
    expect(late.refunds[0]).toMatchObject({ reason: 'Paid by bKash after the fare was paid in cash', status: 'SUCCEEDED' });
    expect(await held(started.id)).toBe(0);
    expect(await balance('DRIVER_DUES', ride.driverId)).toBe(3750); // the cash fare stands
    await booksBalance();
  });

  it('support refunds part of a fare after the drop-off; the commission and the driver give back their share', async () => {
    const ride = await rideWithRider();
    const payment = await pay(ride.riderId, ride.rideId);
    await rideToTheEnd(ride);
    const refund = await expectCall(201, 'post', `/payments/${payment.id}/refund`, adminId, {
      amountTk: 50,
      reason: 'Overcharged: a longer route',
    });
    expect(refund).toMatchObject({ amountTk: 50, status: 'SUCCEEDED', afterSettlement: true });
    // Tk 50 of a Tk 250 fare: Tk 7.50 of commission and Tk 42.50 of the driver's share.
    expect(await balance('DRIVER_EARNINGS', ride.driverId)).toBe(-21_250 + 4250);
    expect(await transferKinds(payment.id)).toEqual(['payment', 'fare-paid', 'refund-due', 'refund-paid']);
    await booksBalance();
  });

  it('a refund the provider refuses gives the amount back to the payment', async () => {
    const ride = await rideWithRider();
    const payment = await pay(ride.riderId, ride.rideId);
    fake.refuseNextRefund();
    const refused = await expectCall(201, 'post', `/payments/${payment.id}/refund`, adminId, {
      amountTk: 50,
      reason: 'Refused by the provider',
    });
    expect(refused).toMatchObject({ status: 'FAILED', failureReason: 'Refund refused (test)' });
    expect(await expectCall(200, 'get', `/payments/${payment.id}`, ride.riderId)).toMatchObject({
      status: 'SUCCEEDED',
      refundedTk: 0,
    });
    expect(await held(payment.id)).toBe(FARE);
    expect(await transferKinds(payment.id)).toEqual(['payment', 'refund-due', 'refund-failed']);

    const second = await expectCall(201, 'post', `/payments/${payment.id}/refund`, adminId, { amountTk: 50, reason: 'Second try' });
    expect(second.status).toBe('SUCCEEDED');
    expect(await held(payment.id)).toBe(FARE - 5000);
    await booksBalance();
  });

  it('an admin records what the bKash portal shows for a refund bKash left unclear', async () => {
    const ride = await rideWithRider();
    const payment = await pay(ride.riderId, ride.rideId);
    // bKash does not answer the refund: it stays PENDING, its amount reserved.
    const refundCall = vi.spyOn(fake, 'refund').mockRejectedValueOnce(new Error('timeout'));
    const open = await expectCall(201, 'post', `/payments/${payment.id}/refund`, adminId, { amountTk: 40, reason: 'Unclear at bKash' });
    refundCall.mockRestore();
    expect(open).toMatchObject({ status: 'PENDING', amountTk: 40 });
    expect(await held(payment.id)).toBe(FARE - 4000);

    const path = `/payments/refunds/${open.id}/resolve`;
    await expectCall(403, 'post', path, ride.riderId, { status: 'SUCCEEDED', note: 'Seen in the portal' });
    await expectCall(400, 'post', path, adminId, { status: 'MAYBE', note: 'Seen in the portal' });
    const resolved = await expectCall(200, 'post', path, adminId, {
      status: 'SUCCEEDED',
      refundTrxId: 'BFR7KXH2Q9',
      note: 'Merchant portal shows it paid',
    });
    expect(resolved).toMatchObject({ status: 'SUCCEEDED', amountTk: 40 });
    expect(await transferKinds(payment.id)).toEqual(['payment', 'refund-due', 'refund-paid']);
    await expectCall(409, 'post', path, adminId, { status: 'FAILED', note: 'A second look' });
    await expectCall(404, 'post', '/payments/refunds/99999999/resolve', adminId, { status: 'FAILED', note: 'No such refund' });
    await booksBalance();
  });

  it('a payment the drop-off never saw (started at that very moment) is refunded by the seat check', async () => {
    const ride = await rideWithRider();
    await rideToTheEnd(ride); // no payment yet: the driver takes cash
    // The app started paying as the drop-off ran: the payment exists only after the fare was settled.
    const late = await app.get(PaymentsService).start({
      purpose: PaymentPurpose.RIDE_FARE,
      payerUserId: ride.riderId,
      ridePassengerId: ride.seatId,
      amountPaisa: FARE,
    });
    await visitCheckout(late.checkoutUrl!);
    const paid = await expectCall(200, 'post', `/payments/${late.id}/confirm`, ride.riderId, { status: 'success' });
    expect(paid.status).toBe('SUCCEEDED');
    expect(await app.get(SeatRefundService).check()).toBeGreaterThanOrEqual(1);
    expect(await expectCall(200, 'get', `/payments/${late.id}`, ride.riderId)).toMatchObject({
      status: 'REFUNDED',
      refundedTk: 250,
    });
    expect(await held(late.id)).toBe(0);
    await booksBalance();
  });

  it('a drop-off and a bKash confirm at the same moment both go through, without a deadlock', async () => {
    for (let round = 0; round < 8; round += 1) {
      const ride = await rideWithRider();
      await expectCall(200, 'post', `/rides/${ride.rideId}/arrive`, ride.driverId);
      await expectCall(200, 'post', `/rides/${ride.rideId}/passengers/${ride.seatId}/pickup`, ride.driverId, { pin: PIN });
      const started = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
      await visitCheckout(started.checkoutUrl);
      const [dropOff, confirmed] = await Promise.all([
        call('post', `/rides/${ride.rideId}/passengers/${ride.seatId}/dropoff`, ride.driverId),
        call('post', `/payments/${started.id}/confirm`, ride.riderId, { status: 'success' }),
      ]);
      expect([dropOff.status, confirmed.status]).toEqual([200, 200]);
      // Either the fare was paid by bKash, or it was taken in cash and the payment given back.
      const payment = await expectCall(200, 'get', `/payments/${started.id}`, ride.riderId);
      expect(
        dropOff.body.data.payment.method === 'BKASH' ? payment.status : `${payment.status} ${payment.refundedTk}`,
      ).toBe(dropOff.body.data.payment.method === 'BKASH' ? 'SUCCEEDED' : 'REFUNDED 250');
      expect(await held(started.id)).toBe(0);
    }
    await booksBalance();
  });

  it('an unpaid payment expires; the seat can be paid again', async () => {
    const ride = await rideWithRider();
    const started = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
    await db.query(`UPDATE payment_intents SET expires_at = now() - interval '1 minute' WHERE id = $1`, [started.id]);
    const payments = app.get(PaymentsService);
    const expired = await payments.resolvePending(await payments.findIntent(started.id));
    expect(expired).toMatchObject({ status: 'EXPIRED' });
    const again = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
    expect(again.id).not.toBe(started.id);
  });

  it('a payment the payer approved but never came back to confirm is recorded by the sweep', async () => {
    const ride = await rideWithRider();
    const started = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
    await visitCheckout(started.checkoutUrl); // ...and the payer closes the browser
    const payments = app.get(PaymentsService);
    const intent: IntentRow = await payments.findIntent(started.id);
    expect((await payments.resolvePending(intent)).status).toBe('SUCCEEDED');
    expect(await held(started.id)).toBe(FARE);
    // Confirming afterwards changes nothing.
    await expectCall(200, 'post', `/payments/${started.id}/confirm`, ride.riderId, { status: 'success' });
    expect(await transferKinds(started.id)).toEqual(['payment']);
  });

  it('the nightly check reports a payment the provider took but this API never recorded', async () => {
    const ride = await rideWithRider();
    const started = await expectCall(201, 'post', `/rides/${ride.rideId}/payment`, ride.riderId);
    await visitCheckout(started.checkoutUrl);
    await fake.complete(started.providerRef); // bKash captured it; the API never heard back

    const today = new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);
    const reconciliation = app.get(PaymentReconciliationService);
    let report: Body = null;
    for (let attempt = 0; attempt < 20 && !report; attempt += 1) {
      // Another test file may be checking the same day right now.
      report = await reconciliation.run(today, true).catch(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return null;
      });
    }
    expect(report).toMatchObject({ date: today, status: 'DONE' });
    expect(report.mismatches).toContainEqual(
      expect.objectContaining({ type: 'PAID_AT_PROVIDER_NOT_HERE', paymentId: started.id }),
    );
    expect(report.mismatches.filter((m: Body) => m.type === 'GATEWAY_BALANCE')).toEqual([]);
  });
});
