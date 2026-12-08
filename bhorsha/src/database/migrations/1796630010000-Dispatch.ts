import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Dispatch (S10, README §11): offers to nearby drivers one by one, then a wave of three.
 *
 * - dispatch_attempts: one row per offer (who, in which round and place of the run, how, with
 *   what outcome). A driver holds at most one open offer (the partial unique index), which is
 *   how a driver is "reserved" while an offer is open.
 * - rides.dispatch_*: where the ride's search stands. The ride itself stays REQUESTED during the
 *   search and after it fails ("no drivers"), so the rider can retry.
 * - A driver who cancels after accepting puts the ride back to REQUESTED for a priority
 *   re-dispatch: the status trigger allows ACCEPTED/ARRIVED > REQUESTED, and the "driver is never
 *   silently replaced" guard allows exactly that reset (driver_id back to NULL).
 */
export class Dispatch1796630010000 implements MigrationInterface {
  name = 'Dispatch1796630010000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rides
        ADD COLUMN dispatch_status      text        NOT NULL DEFAULT 'NONE',
        ADD COLUMN dispatch_round       integer     NOT NULL DEFAULT 0,
        ADD COLUMN dispatch_priority    boolean     NOT NULL DEFAULT false,
        ADD COLUMN dispatch_started_at  timestamptz,
        ADD COLUMN dispatch_finished_at timestamptz,
        ADD CONSTRAINT ck_rides_dispatch_status
          CHECK (dispatch_status IN ('NONE', 'SEARCHING', 'ASSIGNED', 'NO_DRIVERS', 'CANCELLED')),
        ADD CONSTRAINT ck_rides_dispatch_round CHECK (dispatch_round >= 0)
    `);
    await queryRunner.query(`
      CREATE INDEX ix_rides_dispatch_searching
          ON rides (dispatch_priority DESC, dispatch_started_at)
       WHERE dispatch_status = 'SEARCHING'
    `);

    await queryRunner.query(`
      CREATE TABLE dispatch_attempts (
        id           bigint       GENERATED ALWAYS AS IDENTITY,
        ride_id      integer      NOT NULL,
        driver_id    integer      NOT NULL,
        round        integer      NOT NULL,
        sequence     integer      NOT NULL,
        mode         text         NOT NULL,
        status       text         NOT NULL DEFAULT 'OFFERED',
        distance_m   integer      NOT NULL,
        eta_seconds  integer      NOT NULL,
        offered_at   timestamptz  NOT NULL DEFAULT now(),
        expires_at   timestamptz  NOT NULL,
        responded_at timestamptz,
        CONSTRAINT pk_dispatch_attempts PRIMARY KEY (id),
        CONSTRAINT fk_dispatch_attempts_ride FOREIGN KEY (ride_id) REFERENCES rides (id) ON DELETE RESTRICT,
        CONSTRAINT fk_dispatch_attempts_driver FOREIGN KEY (driver_id) REFERENCES driver_profiles (user_id) ON DELETE RESTRICT,
        CONSTRAINT uq_dispatch_attempts_ride_round_driver UNIQUE (ride_id, round, driver_id),
        CONSTRAINT ck_dispatch_attempts_round CHECK (round >= 1),
        CONSTRAINT ck_dispatch_attempts_sequence CHECK (sequence >= 1),
        CONSTRAINT ck_dispatch_attempts_mode CHECK (mode IN ('SEQUENTIAL', 'WAVE')),
        CONSTRAINT ck_dispatch_attempts_status
          CHECK (status IN ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN')),
        CONSTRAINT ck_dispatch_attempts_numbers CHECK (distance_m >= 0 AND eta_seconds >= 0),
        CONSTRAINT ck_dispatch_attempts_responded
          CHECK ((status IN ('OFFERED', 'EXPIRED')) = (responded_at IS NULL))
      )
    `);
    // A driver is reserved while an offer is open: at most one OFFERED row per driver.
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_dispatch_attempts_one_open_per_driver ON dispatch_attempts (driver_id) WHERE status = 'OFFERED'`,
    );
    await queryRunner.query(`CREATE INDEX ix_dispatch_attempts_ride ON dispatch_attempts (ride_id, id)`);
    await queryRunner.query(`CREATE INDEX ix_dispatch_attempts_driver ON dispatch_attempts (driver_id, id DESC)`);
    await queryRunner.query(
      `CREATE INDEX ix_dispatch_attempts_open_expiry ON dispatch_attempts (expires_at) WHERE status = 'OFFERED'`,
    );
    await queryRunner.query(`
      COMMENT ON TABLE dispatch_attempts IS
        'One offer of a ride to a driver (README §11): sequential first, then a wave; the dispatch engine state'
    `);

    await queryRunner.query(`DROP TRIGGER trg_rides_status_transition ON rides`);
    await queryRunner.query(`
      CREATE TRIGGER trg_rides_status_transition
        BEFORE UPDATE OF status ON rides
        FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
        EXECUTE FUNCTION enforce_status_transition(
          'REQUESTED>OFFERING', 'REQUESTED>ACCEPTED', 'REQUESTED>CANCELLED', 'OFFERING>ACCEPTED',
          'OFFERING>CANCELLED', 'ACCEPTED>ARRIVED', 'ACCEPTED>CANCELLED', 'ACCEPTED>REQUESTED',
          'ARRIVED>IN_PROGRESS', 'ARRIVED>CANCELLED', 'ARRIVED>REQUESTED', 'IN_PROGRESS>COMPLETED',
          'IN_PROGRESS>AWAITING_HANDOVER', 'IN_PROGRESS>CANCELLED', 'AWAITING_HANDOVER>IN_PROGRESS',
          'AWAITING_HANDOVER>CANCELLED')
    `);
    await queryRunner.query(guardFunction(true));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER trg_rides_status_transition ON rides`);
    await queryRunner.query(`
      CREATE TRIGGER trg_rides_status_transition
        BEFORE UPDATE OF status ON rides
        FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
        EXECUTE FUNCTION enforce_status_transition(
          'REQUESTED>OFFERING', 'REQUESTED>ACCEPTED', 'REQUESTED>CANCELLED', 'OFFERING>ACCEPTED',
          'OFFERING>CANCELLED', 'ACCEPTED>ARRIVED', 'ACCEPTED>CANCELLED', 'ARRIVED>IN_PROGRESS',
          'ARRIVED>CANCELLED', 'IN_PROGRESS>COMPLETED', 'IN_PROGRESS>AWAITING_HANDOVER',
          'IN_PROGRESS>CANCELLED', 'AWAITING_HANDOVER>IN_PROGRESS', 'AWAITING_HANDOVER>CANCELLED')
    `);
    await queryRunner.query(guardFunction(false));
    await queryRunner.query(`DROP TABLE IF EXISTS dispatch_attempts`);
    await queryRunner.query(`DROP INDEX IF EXISTS ix_rides_dispatch_searching`);
    await queryRunner.query(`
      ALTER TABLE rides
        DROP CONSTRAINT IF EXISTS ck_rides_dispatch_round,
        DROP CONSTRAINT IF EXISTS ck_rides_dispatch_status,
        DROP COLUMN IF EXISTS dispatch_finished_at,
        DROP COLUMN IF EXISTS dispatch_started_at,
        DROP COLUMN IF EXISTS dispatch_priority,
        DROP COLUMN IF EXISTS dispatch_round,
        DROP COLUMN IF EXISTS dispatch_status
    `);
  }
}

/**
 * rides_update_guards: the version bump, "an assigned driver is never silently replaced" and "a
 * ride closes only after its passengers". With resetAllowed, the second rule lets a driver who
 * cancelled put the ride back to REQUESTED (driver_id NULL) for re-dispatch, and nothing else.
 */
function guardFunction(resetAllowed: boolean): string {
  const reset = resetAllowed
    ? `
     AND NOT (NEW.status = 'REQUESTED' AND NEW.driver_id IS NULL AND OLD.status IN ('ACCEPTED', 'ARRIVED'))`
    : '';
  return `
CREATE OR REPLACE FUNCTION rides_update_guards() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 1. Every change produces a new version (optimistic concurrency, stale socket events).
  NEW.version := OLD.version + 1;

  -- 2. Exactly one winner: an assigned driver is never silently replaced. Only a breakdown
  --    handover (AWAITING_HANDOVER) may give the ride to a new driver.
  IF OLD.driver_id IS NOT NULL
     AND NEW.driver_id IS DISTINCT FROM OLD.driver_id
     AND OLD.status <> 'AWAITING_HANDOVER'${reset} THEN
    RAISE EXCEPTION 'Ride % already has driver %', OLD.id, OLD.driver_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_rides_driver_locked', TABLE = TG_TABLE_NAME;
  END IF;

  -- 3. A ride finishes only after every passenger is closed (DROPPED, CANCELLED or
  --    NO_SHOW). Otherwise that rider keeps a live seat and can never book again.
  IF NEW.status IN ('COMPLETED', 'CANCELLED')
     AND NEW.status IS DISTINCT FROM OLD.status
     AND EXISTS (SELECT 1 FROM ride_passengers p
                  WHERE p.ride_id = NEW.id AND p.status IN ('CONFIRMED', 'PICKED_UP')) THEN
    RAISE EXCEPTION 'Ride % still has waiting or onboard passengers; close them first', NEW.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_rides_close_with_live_passengers', TABLE = TG_TABLE_NAME;
  END IF;

  RETURN NEW;
END $$`;
}
