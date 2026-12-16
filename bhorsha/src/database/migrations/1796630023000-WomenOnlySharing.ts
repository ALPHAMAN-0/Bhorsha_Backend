import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Women-only sharing (R16, FR-SH-9). A rider may say she is a woman (self-declared, kept only for
 * this) and book a shared ride for women only. The database itself keeps the promise: a women-only
 * ride never gets a seat for anyone else, a ride turns women-only only when every rider on it is a
 * woman, and a rider on a women-only ride cannot change her answer until it ends. The feature stays
 * off (WOMEN_ONLY_SHARING_ENABLED) until the team's policy review.
 */
export class WomenOnlySharing1796630023000 implements MigrationInterface {
  name = 'WomenOnlySharing1796630023000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE users ADD COLUMN gender varchar(6),
        ADD CONSTRAINT ck_users_gender CHECK (gender IN ('FEMALE', 'MALE', 'OTHER'))
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN users.gender IS
        'Self-declared, optional, used only for women-only sharing (R16) and never shown to other users'
    `);
    await queryRunner.query(`
      ALTER TABLE rides ADD COLUMN women_only boolean NOT NULL DEFAULT false,
        ADD CONSTRAINT ck_rides_women_only_shared CHECK (NOT women_only OR is_shared)
    `);
    await queryRunner.query(`COMMENT ON COLUMN rides.women_only IS 'Only women may hold a seat (R16, FR-SH-9)'`);

    // 1. A seat on a women-only ride is for a woman.
    await queryRunner.query(`
      CREATE FUNCTION ride_passengers_women_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM rides r WHERE r.id = NEW.ride_id AND r.women_only)
           AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.rider_id AND u.gender = 'FEMALE') THEN
          RAISE EXCEPTION 'Ride % is for women only', NEW.ride_id
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_ride_passengers_women_only', TABLE = TG_TABLE_NAME;
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER trg_ride_passengers_women_only BEFORE INSERT ON ride_passengers
        FOR EACH ROW EXECUTE FUNCTION ride_passengers_women_only()
    `);

    // 2. A ride turns women-only only when every live seat is a woman's.
    await queryRunner.query(`
      CREATE FUNCTION rides_women_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.women_only AND NOT OLD.women_only AND EXISTS (
             SELECT 1 FROM ride_passengers p JOIN users u ON u.id = p.rider_id
              WHERE p.ride_id = NEW.id AND p.status IN ('CONFIRMED', 'PICKED_UP')
                AND u.gender IS DISTINCT FROM 'FEMALE') THEN
          RAISE EXCEPTION 'Ride % has a rider who is not a woman', NEW.id
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_rides_women_only', TABLE = TG_TABLE_NAME;
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER trg_rides_women_only BEFORE UPDATE OF women_only ON rides
        FOR EACH ROW EXECUTE FUNCTION rides_women_only()
    `);

    // 3. A woman on a women-only ride keeps her answer until her seat closes.
    await queryRunner.query(`
      CREATE FUNCTION users_gender_women_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.gender = 'FEMALE' AND NEW.gender IS DISTINCT FROM 'FEMALE' AND EXISTS (
             SELECT 1 FROM ride_passengers p JOIN rides r ON r.id = p.ride_id
              WHERE p.rider_id = NEW.id AND p.status IN ('CONFIRMED', 'PICKED_UP') AND r.women_only) THEN
          RAISE EXCEPTION 'User % is on a women-only ride', NEW.id
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_users_gender_women_only', TABLE = TG_TABLE_NAME;
        END IF;
        RETURN NEW;
      END $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER trg_users_gender_women_only BEFORE UPDATE OF gender ON users
        FOR EACH ROW EXECUTE FUNCTION users_gender_women_only()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS trg_users_gender_women_only ON users`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS users_gender_women_only()`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS trg_rides_women_only ON rides`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS rides_women_only()`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS trg_ride_passengers_women_only ON ride_passengers`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS ride_passengers_women_only()`);
    await queryRunner.query(`ALTER TABLE rides DROP COLUMN IF EXISTS women_only`);
    await queryRunner.query(`ALTER TABLE users DROP COLUMN IF EXISTS gender`);
  }
}
