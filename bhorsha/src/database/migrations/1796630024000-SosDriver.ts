import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Who drove, and in what, when an SOS was sent (FR-TR-5). The ride alone cannot say it later: a
 * driver who cancels leaves the ride without a driver, and a handover puts another one on it.
 */
export class SosDriver1796630024000 implements MigrationInterface {
  name = 'SosDriver1796630024000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE sos_events
        ADD COLUMN driver_id  integer,
        ADD COLUMN vehicle_id integer,
        ADD CONSTRAINT fk_sos_events_driver FOREIGN KEY (driver_id) REFERENCES driver_profiles (user_id) ON DELETE RESTRICT,
        ADD CONSTRAINT fk_sos_events_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles (id) ON DELETE RESTRICT,
        ADD CONSTRAINT ck_sos_events_driver CHECK (driver_id IS NULL OR ride_id IS NOT NULL)
    `);
    // Alerts sent before this: the ride's driver is the best that is known.
    await queryRunner.query(`
      UPDATE sos_events s SET driver_id = r.driver_id, vehicle_id = r.vehicle_id
        FROM rides r
       WHERE r.id = s.ride_id AND r.driver_id IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE sos_events DROP COLUMN IF EXISTS vehicle_id, DROP COLUMN IF EXISTS driver_id`);
  }
}
