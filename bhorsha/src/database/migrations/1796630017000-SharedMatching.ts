import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Automatic matching (R10, FR-SH-2): the matcher turns a waiting Share booking into a join request
 * to the best running shared ride or route offer. Such a request keeps the booking it came from
 * (booking_ride_id: never ask the same driver twice for one booking, and never seat a rider whose
 * booking is gone) and what the two sides are shown (match_info: added minutes, ETAs, co-riders).
 */
export class SharedMatching1796630017000 implements MigrationInterface {
  name = 'SharedMatching1796630017000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE join_requests
        ADD COLUMN booking_ride_id integer,
        ADD COLUMN match_info jsonb,
        ADD CONSTRAINT fk_join_requests_booking_ride FOREIGN KEY (booking_ride_id) REFERENCES rides (id) ON DELETE RESTRICT,
        ADD CONSTRAINT ck_join_requests_match CHECK (
          (booking_ride_id IS NULL) = (match_info IS NULL)
          AND (match_info IS NULL OR (jsonb_typeof(match_info) = 'object' AND initiated_by = 'RIDER'))
        )
    `);
    await queryRunner.query(`
      CREATE INDEX ix_join_requests_booking ON join_requests (booking_ride_id) WHERE booking_ride_id IS NOT NULL
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN join_requests.booking_ride_id IS
        'Set when the matcher made this request: the rider''s waiting Share booking it came from (R10)'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN join_requests.match_info IS
        'What the matcher found: added seconds, pickup and arrival ETA, co-riders, the stops (R10)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS ix_join_requests_booking`);
    await queryRunner.query(`
      ALTER TABLE join_requests
        DROP CONSTRAINT IF EXISTS ck_join_requests_match,
        DROP CONSTRAINT IF EXISTS fk_join_requests_booking_ride,
        DROP COLUMN IF EXISTS match_info,
        DROP COLUMN IF EXISTS booking_ride_id
    `);
  }
}
