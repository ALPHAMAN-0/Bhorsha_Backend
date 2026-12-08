import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cancellation fee (S13, README §11 and §14): riders cancel free for 2 minutes after a driver
 * accepted, or when the driver's ETA grew by 5 minutes or more; after that a fee goes to the driver.
 *
 * ride_passengers (one row per seat, so a shared ride charges each rider for their own seat):
 *   - accepted_eta_seconds: the driver's straight-line pickup ETA when they accepted (NULL when
 *     unknown: the driver sent no location, or the seat joined an accepted ride later).
 *   - cancel_fee_paisa: the fee charged when this seat was cancelled (0 = none).
 *   - cancel_fee_from_held_paisa: the part of that fee taken from the seat's bKash payment; the
 *     rest became the rider's unpaid dues, collected with their next cash fare.
 *   - cancel_fee_driver_id: the driver the fee went to (the ride's driver then; the ride may be
 *     re-dispatched to another driver later), so the earnings report can add fees up from these rows.
 *   - cancel_fee_waived_reason: why a cancelled seat paid nothing (NULL when a fee was charged).
 * rides:
 *   - cancelled_by_driver_id: the driver who cancelled after accepting. A metric, not a strike
 *     (README §11); it is set even when the ride ends COMPLETED because someone was already dropped off.
 */
export class CancellationFees1796630008000 implements MigrationInterface {
  name = 'CancellationFees1796630008000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ride_passengers
        ADD COLUMN accepted_eta_seconds       integer,
        ADD COLUMN cancel_fee_paisa           bigint      NOT NULL DEFAULT 0,
        ADD COLUMN cancel_fee_from_held_paisa bigint      NOT NULL DEFAULT 0,
        ADD COLUMN cancel_fee_driver_id       integer,
        ADD COLUMN cancel_fee_waived_reason   varchar(30),
        ADD CONSTRAINT fk_ride_passengers_cancel_fee_driver FOREIGN KEY (cancel_fee_driver_id)
          REFERENCES driver_profiles (user_id) ON DELETE RESTRICT,
        ADD CONSTRAINT ck_ride_passengers_cancel_fee_driver
          CHECK ((cancel_fee_paisa > 0) = (cancel_fee_driver_id IS NOT NULL)),
        ADD CONSTRAINT ck_ride_passengers_accepted_eta CHECK (accepted_eta_seconds IS NULL OR accepted_eta_seconds >= 0),
        ADD CONSTRAINT ck_ride_passengers_cancel_fee CHECK (cancel_fee_paisa >= 0),
        ADD CONSTRAINT ck_ride_passengers_cancel_fee_held
          CHECK (cancel_fee_from_held_paisa >= 0 AND cancel_fee_from_held_paisa <= cancel_fee_paisa),
        ADD CONSTRAINT ck_ride_passengers_cancel_fee_waived
          CHECK (cancel_fee_waived_reason IS NULL OR cancel_fee_waived_reason IN
                 ('NO_DRIVER_YET', 'WITHIN_FREE_WINDOW', 'DRIVER_ETA_GREW', 'FEE_NOT_CONFIGURED')),
        ADD CONSTRAINT ck_ride_passengers_cancel_fee_or_waived
          CHECK (cancel_fee_paisa = 0 OR cancel_fee_waived_reason IS NULL),
        ADD CONSTRAINT ck_ride_passengers_cancel_fee_cancelled
          CHECK ((cancel_fee_paisa = 0 AND cancel_fee_waived_reason IS NULL) OR status = 'CANCELLED')`);
    await queryRunner.query(`
      ALTER TABLE rides
        ADD COLUMN cancelled_by_driver_id integer,
        ADD CONSTRAINT fk_rides_cancelled_by_driver FOREIGN KEY (cancelled_by_driver_id)
          REFERENCES driver_profiles (user_id) ON DELETE RESTRICT`);
    // The driver's cancellation metric, and the earnings report's fees by driver and time.
    await queryRunner.query(`
      CREATE INDEX ix_rides_cancelled_by_driver ON rides (cancelled_by_driver_id)
        WHERE cancelled_by_driver_id IS NOT NULL`);
    await queryRunner.query(`
      CREATE INDEX ix_ride_passengers_cancel_fee ON ride_passengers (cancel_fee_driver_id, cancelled_at)
        WHERE cancel_fee_paisa > 0`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS ix_ride_passengers_cancel_fee');
    await queryRunner.query('DROP INDEX IF EXISTS ix_rides_cancelled_by_driver');
    await queryRunner.query(`
      ALTER TABLE rides
        DROP CONSTRAINT IF EXISTS fk_rides_cancelled_by_driver,
        DROP COLUMN IF EXISTS cancelled_by_driver_id`);
    await queryRunner.query(`
      ALTER TABLE ride_passengers
        DROP CONSTRAINT IF EXISTS ck_ride_passengers_cancel_fee_cancelled,
        DROP CONSTRAINT IF EXISTS ck_ride_passengers_cancel_fee_driver,
        DROP CONSTRAINT IF EXISTS fk_ride_passengers_cancel_fee_driver,
        DROP CONSTRAINT IF EXISTS ck_ride_passengers_cancel_fee_or_waived,
        DROP CONSTRAINT IF EXISTS ck_ride_passengers_cancel_fee_waived,
        DROP CONSTRAINT IF EXISTS ck_ride_passengers_cancel_fee_held,
        DROP CONSTRAINT IF EXISTS ck_ride_passengers_cancel_fee,
        DROP CONSTRAINT IF EXISTS ck_ride_passengers_accepted_eta,
        DROP COLUMN IF EXISTS cancel_fee_waived_reason,
        DROP COLUMN IF EXISTS cancel_fee_driver_id,
        DROP COLUMN IF EXISTS cancel_fee_from_held_paisa,
        DROP COLUMN IF EXISTS cancel_fee_paisa,
        DROP COLUMN IF EXISTS accepted_eta_seconds`);
  }
}
