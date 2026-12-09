import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ride breadcrumbs (S9, README §10): the driver's position, saved about every 15 s while a ride is
 * in progress, for disputes and route replay. Plain lat/lng columns: no PostGIS, no partitions yet.
 * Location history is kept 90 days (README NFR-08); the purge job is not part of this step.
 */
export class RideBreadcrumbs1796630009000 implements MigrationInterface {
  name = 'RideBreadcrumbs1796630009000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE ride_breadcrumbs (
        id          bigint        GENERATED ALWAYS AS IDENTITY,
        ride_id     integer       NOT NULL,
        driver_id   integer       NOT NULL,
        lat         numeric(9,6)  NOT NULL,
        lng         numeric(9,6)  NOT NULL,
        recorded_at timestamptz   NOT NULL DEFAULT now(),
        CONSTRAINT pk_ride_breadcrumbs PRIMARY KEY (id),
        CONSTRAINT fk_ride_breadcrumbs_ride FOREIGN KEY (ride_id) REFERENCES rides (id) ON DELETE RESTRICT,
        CONSTRAINT fk_ride_breadcrumbs_driver FOREIGN KEY (driver_id) REFERENCES driver_profiles (user_id) ON DELETE RESTRICT,
        CONSTRAINT ck_ride_breadcrumbs_lat CHECK (lat BETWEEN -90 AND 90),
        CONSTRAINT ck_ride_breadcrumbs_lng CHECK (lng BETWEEN -180 AND 180)
      )
    `);
    await queryRunner.query(`CREATE INDEX ix_ride_breadcrumbs_ride_time ON ride_breadcrumbs (ride_id, recorded_at)`);
    await queryRunner.query(`
      COMMENT ON TABLE ride_breadcrumbs IS
        'The driver position every ~15 s while a ride is in progress (README §10); kept 90 days'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ride_breadcrumbs`);
  }
}
