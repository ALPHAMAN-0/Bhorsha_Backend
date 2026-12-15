import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DataSource, type QueryRunner } from 'typeorm';
import { RIDE_EARNINGS_SQL } from '../src/modules/ledger/ride-earnings.js';

/**
 * RIDE_EARNINGS_SQL against the real schema, in a transaction that is always rolled back:
 * a seat with several payment intents (paid, refunded, paid again) is one row and is counted
 * once, and jam protection is summed from the driver's ledger postings (business key jam:*).
 */
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const db = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  username: process.env.DB_USER,
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME,
  ssl: process.env.DB_SSL === 'true',
});

beforeAll(() => db.initialize());
afterAll(() => db.destroy());

async function withScene(
  work: (runner: QueryRunner, ids: { driver: number; rider: number; seat: number }) => Promise<void>,
) {
  const runner = db.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  try {
    const tag = randomUUID().slice(0, 8);
    const user = async (role: string, n: number) =>
      (
        await runner.query(
          `INSERT INTO users (full_name, phone, password_hash, role) VALUES ($1, $2, 'x', $3) RETURNING id`,
          // ck_users_phone_format needs 3-9 after +8801: fix that digit, never take it from the clock.
          [`earn ${tag}`, `+88018${String(Date.now() + n).slice(-8)}`, role],
        )
      )[0].id as number;
    const driver = await user('DRIVER', 1);
    const rider = await user('RIDER', 2);
    await runner.query(`INSERT INTO driver_profiles (user_id, licence_no) VALUES ($1, $2)`, [driver, `L-${tag}`]);
    const [vehicle] = await runner.query(
      `INSERT INTO vehicles (driver_id, type, reg_no, seats) VALUES ($1, 'CAR', $2, 3) RETURNING id`,
      [driver, `R-${tag}`],
    );
    const [ride] = await runner.query(
      `INSERT INTO rides (vehicle_type, seats_total, seats_free, driver_id, vehicle_id, status, accepted_at, started_at, completed_at) VALUES ('CAR', 3, 0, $1, $2, 'COMPLETED', now(), now(), now()) RETURNING id`,
      [driver, vehicle.id],
    );
    const [seat] = await runner.query(
      `INSERT INTO ride_passengers (ride_id, rider_id, pickup_lat, pickup_lng, drop_lat, drop_lng, distance_m,
                                    locked_fare_paisa, ceiling_paisa, pricing_snapshot, pickup_pin, status, arrived_at, picked_up_at, dropped_at)
       VALUES ($1, $2, 23.78, 90.4, 23.79, 90.41, 4000, 10000, 20000, '{"commissionBps":1000}', '1234', 'DROPPED', now() - interval '2 minutes', now() - interval '1 minute', now())
       RETURNING id`,
      [ride.id, rider],
    );
    await work(runner, { driver, rider, seat: seat.id });
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
  }
}

const intent = (runner: QueryRunner, ids: { rider: number; seat: number }, status: string, refunded: number) =>
  runner.query(
    `INSERT INTO payment_intents (purpose, payer_user_id, ride_passenger_id, amount_paisa, refunded_paisa, status, provider, expires_at)
     VALUES ('RIDE_FARE', $1, $2, 10000, $3, $4, 'FAKE', now() + interval '1 hour')`,
    [ids.rider, ids.seat, refunded, status],
  );

const earnings = async (runner: QueryRunner, driver: number) =>
  (await runner.query(RIDE_EARNINGS_SQL, [driver, null, null, 1500]))[0] as Record<string, string | number>;

describe('RIDE_EARNINGS_SQL', () => {
  it('counts a seat once when it was paid, refunded and paid again', async () => {
    await withScene(async (runner, ids) => {
      await intent(runner, ids, 'REFUNDED', 10000);
      await intent(runner, ids, 'SUCCEEDED', 0);

      const row = await earnings(runner, ids.driver);

      expect(Number(row.cashRideCount)).toBe(0);
      expect(Number(row.cashFaresPaisa)).toBe(0); // the fare was paid by bKash, once
      expect(Number(row.cashCommissionPaisa)).toBe(0);
    });
  });

  it('counts the cash part of a part-paid seat once', async () => {
    await withScene(async (runner, ids) => {
      await runner.query(`UPDATE ride_passengers SET locked_fare_paisa = 25000, ceiling_paisa = 30000 WHERE id = $1`, [ids.seat]);
      await intent(runner, ids, 'REFUNDED', 10000);
      await intent(runner, ids, 'SUCCEEDED', 0);

      const row = await earnings(runner, ids.driver);

      expect(Number(row.cashRideCount)).toBe(1);
      expect(Number(row.cashFaresPaisa)).toBe(15000); // 25000 less the one 10000 payment standing
      expect(Number(row.cashCommissionPaisa)).toBe(1500); // 10% locked in the seat
    });
  });

  it('counts a fully cash seat in full, and a refunded-only seat as cash', async () => {
    await withScene(async (runner, ids) => {
      expect(Number((await earnings(runner, ids.driver)).cashFaresPaisa)).toBe(10000);
      await intent(runner, ids, 'REFUNDED', 10000);
      expect(Number((await earnings(runner, ids.driver)).cashFaresPaisa)).toBe(10000);
    });
  });

  it('sums the jam protection posted to the driver, and not that of another driver', async () => {
    await withScene(async (runner, ids) => {
      const post = async (key: string, driverId: number, paisa: number) => {
        const [transfer] = await runner.query(
          `INSERT INTO ledger_transfers (kind, business_key) VALUES ('JAM_PROTECTION', $1) RETURNING id`,
          [key],
        );
        const [earn] = await runner.query(
          `INSERT INTO ledger_accounts (kind, owner_user_id) VALUES ('DRIVER_EARNINGS', $1)
           ON CONFLICT ON CONSTRAINT uq_ledger_accounts_kind_owner DO UPDATE SET kind = excluded.kind RETURNING id`,
          [driverId],
        );
        const [jam] = await runner.query(`SELECT id FROM ledger_accounts WHERE kind = 'JAM_PROTECTION'`);
        await runner.query(`INSERT INTO ledger_entries (transfer_id, account_id, amount_paisa) VALUES ($1, $2, $3), ($1, $4, $5)`, [
          transfer.id,
          jam.id,
          paisa,
          earn.id,
          -paisa,
        ]);
      };
      const tag = randomUUID();
      await post(`jam:${tag}-1`, ids.driver, 800);
      await post(`jam:${tag}-2`, ids.driver, 450);
      await post(`jam:${tag}-3`, ids.rider, 9999); // someone else's account

      expect(Number((await earnings(runner, ids.driver)).jamProtectionPaisa)).toBe(1250);
      const future = (await runner.query(RIDE_EARNINGS_SQL, [ids.driver, new Date(Date.now() + 86_400_000), null, 1500]))[0];
      expect(Number(future.jamProtectionPaisa)).toBe(0);
    });
  });
});
