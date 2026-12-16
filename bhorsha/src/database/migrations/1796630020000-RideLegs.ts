import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Breakdown handover (R13, FR-HO-1..5): the legs of a ride, one per driver who drove it. A ride
 * gets legs only when its driver reports a breakdown: leg 1 is the first driver, up to the
 * breakdown point; each driver who takes over adds the next leg. A ride without legs had one
 * driver. Each fare is split across the legs by the distance its passenger rode in each.
 *
 * A leg is written once and ended at most once (the breakdown): ride_legs_guard refuses any other
 * change and every delete, so the split of a settled fare can always be traced.
 */
export class RideLegs1796630020000 implements MigrationInterface {
  name = 'RideLegs1796630020000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE ride_legs (
        id              integer      GENERATED ALWAYS AS IDENTITY,
        ride_id         integer      NOT NULL,
        leg_no          smallint     NOT NULL,
        driver_id       integer      NOT NULL,
        vehicle_id      integer      NOT NULL,
        started_at      timestamptz  NOT NULL,
        broke_down_at   timestamptz,
        breakdown_lat   geo_lat,
        breakdown_lng   geo_lng,
        breakdown_note  varchar(200),
        created_at      timestamptz  NOT NULL DEFAULT now(),
        updated_at      timestamptz  NOT NULL DEFAULT now(),
        CONSTRAINT pk_ride_legs PRIMARY KEY (id),
        CONSTRAINT fk_ride_legs_ride FOREIGN KEY (ride_id) REFERENCES rides (id) ON DELETE RESTRICT,
        CONSTRAINT fk_ride_legs_driver FOREIGN KEY (driver_id) REFERENCES driver_profiles (user_id) ON DELETE RESTRICT,
        CONSTRAINT fk_ride_legs_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles (id) ON DELETE RESTRICT,
        CONSTRAINT uq_ride_legs_ride_leg UNIQUE (ride_id, leg_no),
        CONSTRAINT ck_ride_legs_leg_no CHECK (leg_no >= 1),
        CONSTRAINT ck_ride_legs_breakdown CHECK (
          (broke_down_at IS NULL) = (breakdown_lat IS NULL)
          AND (broke_down_at IS NULL) = (breakdown_lng IS NULL)
          AND (breakdown_note IS NULL OR broke_down_at IS NOT NULL)),
        CONSTRAINT ck_ride_legs_note CHECK (breakdown_note IS NULL OR char_length(btrim(breakdown_note)) >= 1),
        CONSTRAINT ck_ride_legs_times CHECK (broke_down_at IS NULL OR broke_down_at >= started_at)
      )
    `);
    // At most one leg of a ride is still being driven.
    await queryRunner.query(`CREATE UNIQUE INDEX uq_ride_legs_one_open ON ride_legs (ride_id) WHERE broke_down_at IS NULL`);
    await queryRunner.query(`CREATE INDEX ix_ride_legs_driver ON ride_legs (driver_id, id DESC)`);
    await queryRunner.query(`
      CREATE FUNCTION ride_legs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'Ride legs are never deleted'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_ride_legs_frozen', TABLE = TG_TABLE_NAME;
        END IF;
        IF OLD.broke_down_at IS NOT NULL
           OR NEW.ride_id IS DISTINCT FROM OLD.ride_id
           OR NEW.leg_no IS DISTINCT FROM OLD.leg_no
           OR NEW.driver_id IS DISTINCT FROM OLD.driver_id
           OR NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id
           OR NEW.started_at IS DISTINCT FROM OLD.started_at
           OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
          RAISE EXCEPTION 'Leg % of ride % can only be ended once, by a breakdown', OLD.leg_no, OLD.ride_id
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_ride_legs_frozen', TABLE = TG_TABLE_NAME;
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER trg_ride_legs_guard BEFORE UPDATE OR DELETE ON ride_legs
        FOR EACH ROW EXECUTE FUNCTION ride_legs_guard()
    `);
    await queryRunner.query(`
      CREATE TRIGGER trg_ride_legs_updated_at BEFORE UPDATE ON ride_legs
        FOR EACH ROW EXECUTE FUNCTION set_updated_at()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE ride_legs IS
        'One row per driver of a ride that had a breakdown; fares are split across the legs (R13, FR-HO-3)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ride_legs`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS ride_legs_guard()`);
  }
}
