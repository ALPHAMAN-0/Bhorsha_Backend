import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for the real-time layer and the queries that read it (review of S9 and S11):
 *  - rides: a partial index on the rides that are not over, with the exact predicate of the ops
 *    snapshot (`status NOT IN ('COMPLETED', 'CANCELLED') ORDER BY id DESC LIMIT 1000`). Without it
 *    the query walks the primary key through every finished ride when few are live.
 *  - ride_breadcrumbs: BRIN on recorded_at (rows arrive in time order, so the retention delete finds
 *    the old ones cheaply) and a btree on driver_id (the foreign key to driver_profiles).
 *  - driver_profiles: a partial index on the online drivers' position, for the surge and dispatch
 *    queries that filter ONLINE drivers by a lat/lng box.
 */
export class RealtimeIndexes1796630012000 implements MigrationInterface {
  name = 'RealtimeIndexes1796630012000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX ix_rides_live ON rides (id DESC) WHERE status NOT IN ('COMPLETED', 'CANCELLED')`,
    );
    await queryRunner.query(
      `CREATE INDEX ix_ride_breadcrumbs_recorded_brin ON ride_breadcrumbs USING brin (recorded_at)`,
    );
    await queryRunner.query(`CREATE INDEX ix_ride_breadcrumbs_driver ON ride_breadcrumbs (driver_id)`);
    await queryRunner.query(
      `CREATE INDEX ix_driver_profiles_online_pos ON driver_profiles (last_lat, last_lng) WHERE status = 'ONLINE'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS ix_driver_profiles_online_pos`);
    await queryRunner.query(`DROP INDEX IF EXISTS ix_ride_breadcrumbs_driver`);
    await queryRunner.query(`DROP INDEX IF EXISTS ix_ride_breadcrumbs_recorded_brin`);
    await queryRunner.query(`DROP INDEX IF EXISTS ix_rides_live`);
  }
}
