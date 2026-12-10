import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

/**
 * Dispatch under load (S10): one ride is offered to 50 drivers at the same moment (a worst-case
 * wave) and all 50 accept at once. The ride row lock gives exactly one winner: the other 49 get
 * 409 and their offers are withdrawn, and the ride has one driver.
 *
 * It creates its own drivers, vehicles, rider and ride, so run it against a test database. The
 * drivers name themselves with x-user-id: ALLOW_X_USER_ID is switched on below.
 */

// vi.hoisted runs this before the imports above. ConfigModule reads the environment when AppModule
// is imported, so a value set in beforeAll comes too late for a variable that is already set (CI
// sets ALLOW_X_USER_ID=false, a .env may set the other).
vi.hoisted(() => {
  process.env.ALLOW_X_USER_ID = 'true';
  process.env.DRIVER_OFFLINE_AFTER_SECONDS = '600';
});

describe('Dispatch concurrency: 50 drivers accept one ride at once (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication({ logger: ['error'] });
    configureApp(app);
    await app.init();
    db = moduleFixture.get(DataSource);
  }, 30000);

  afterAll(async () => {
    await app?.close();
  });

  it('lets exactly 1 of 50 offered drivers win the ride (49 get 409, 49 offers withdrawn)', async () => {
    const run = String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
    const one = async <T>(sql: string, params: unknown[] = []): Promise<T> => (await db.query(sql, params))[0] as T;

    const rider = await one<{ id: number }>(
      `INSERT INTO users (full_name, phone, password_hash, role) VALUES ('Race Rider', $1, 'x', 'RIDER') RETURNING id`,
      [`+88017${run}99`],
    );
    const ride = await one<{ id: number }>(
      `INSERT INTO rides (vehicle_type, is_shared, seats_total, seats_free, dispatch_status, dispatch_round, dispatch_started_at)
       VALUES ('CAR', false, 3, 0, 'SEARCHING', 1, now()) RETURNING id`,
    );
    await db.query(
      `INSERT INTO ride_passengers (ride_id, rider_id, seats, pickup_lat, pickup_lng, drop_lat, drop_lng,
                                    distance_m, locked_fare_paisa, ceiling_paisa, pricing_snapshot, pickup_pin)
       VALUES ($1, $2, 1, 23.7925, 90.4078, 23.7915, 90.4150, 3500, 7000, 9000, '{}'::jsonb, '1234')`,
      [ride.id, rider.id],
    );

    // 50 verified ONLINE drivers with a CAR, each holding an open offer of this ride (a wave of 50).
    const drivers: number[] = [];
    for (let i = 1; i <= 50; i++) {
      const driver = await one<{ id: number }>(
        `INSERT INTO users (full_name, phone, password_hash, role) VALUES ($1, $2, 'x', 'DRIVER') RETURNING id`,
        [`Race Driver ${i}`, `+88013${run}${String(i).padStart(2, '0')}`],
      );
      await db.query(
        `INSERT INTO driver_profiles (user_id, licence_no, verification, reviewed_by, reviewed_at, status,
                                      last_lat, last_lng, last_location_at)
         VALUES ($1, $2, 'VERIFIED', (SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1), now(),
                 'ONLINE', 23.7925, 90.4078, now())`,
        [driver.id, `RACE-${run}-${i}`],
      );
      await db.query(`INSERT INTO vehicles (driver_id, type, reg_no, seats) VALUES ($1, 'CAR', $2, 3)`, [driver.id, `RACE-${run}-${i}`]);
      await db.query(
        `INSERT INTO dispatch_attempts (ride_id, driver_id, round, sequence, mode, distance_m, eta_seconds, expires_at)
         VALUES ($1, $2, 1, $3, 'WAVE', 500, 90, now() + interval '5 minutes')`,
        [ride.id, driver.id, i],
      );
      drivers.push(driver.id);
    }

    const startTime = Date.now();
    const results = await Promise.allSettled(
      drivers.map((id) =>
        request(app.getHttpServer())
          .post(`/api/v1/rides/${ride.id}/accept`)
          .set('x-user-id', String(id))
          .set('Idempotency-Key', randomUUID())
          .send(),
      ),
    );
    console.log(`50 parallel accepts of ride ${ride.id} took ${Date.now() - startTime} ms`);
    const statuses = results.map((r) => (r.status === 'fulfilled' ? r.value.status : 0));
    const won = statuses.filter((s) => s === 200).length;
    const conflicts = statuses.filter((s) => s === 409).length;
    console.log(`won: ${won}, 409: ${conflicts}, other: ${50 - won - conflicts}`);
    expect(won).toBe(1);
    expect(conflicts).toBe(49);

    const winner = drivers[statuses.indexOf(200)];
    const final = await one<{ driver_id: number; status: string; dispatch_status: string }>(
      'SELECT driver_id, status, dispatch_status FROM rides WHERE id = $1',
      [ride.id],
    );
    expect(final).toEqual({ driver_id: winner, status: 'ACCEPTED', dispatch_status: 'ASSIGNED' });
    const attempts: { status: string; n: number }[] = await db.query(
      `SELECT status, count(*)::int AS n FROM dispatch_attempts WHERE ride_id = $1 GROUP BY status ORDER BY status`,
      [ride.id],
    );
    expect(attempts).toEqual([
      { status: 'ACCEPTED', n: 1 },
      { status: 'WITHDRAWN', n: 49 },
    ]);
    // Nobody is left reserved by an open offer of this ride.
    const open = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM dispatch_attempts WHERE ride_id = $1 AND status = 'OFFERED'`,
      [ride.id],
    );
    expect(open.n).toBe(0);
  }, 60000);
});
