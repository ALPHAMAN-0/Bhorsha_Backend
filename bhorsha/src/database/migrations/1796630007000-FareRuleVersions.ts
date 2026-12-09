import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rest of the fare rules (S11, FR-PR-1, FR-PR-3, FR-PR-4, FR-PR-5, README section 13).
 *
 * - fare_rules becomes a version history. A change closes the current row (effective_to) and
 *   inserts a new one. The current row of a vehicle type is the one with effective_to IS NULL.
 *   uq_fare_rules_vehicle_type (one row per type) is replaced by a partial unique index on the
 *   current rows, so history rows can repeat a type.
 * - per_min_paisa is the per-minute part of the fare (traffic time). Seeded per vehicle type:
 *   BIKE Tk 0.50, CNG Tk 0.80, CAR Tk 1.00 a minute. The legal ceiling has no per-minute part,
 *   so the ceiling still caps the whole fare.
 */
export class FareRuleVersions1796630007000 implements MigrationInterface {
  name = 'FareRuleVersions1796630007000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE fare_rules
        ADD COLUMN per_min_paisa  bigint      NOT NULL DEFAULT 0,
        ADD COLUMN effective_from timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN effective_to   timestamptz`);
    await queryRunner.query(`UPDATE fare_rules SET effective_from = created_at`);
    await queryRunner.query(`
      UPDATE fare_rules
         SET per_min_paisa = CASE vehicle_type WHEN 'BIKE' THEN 50 WHEN 'CNG' THEN 80 ELSE 100 END`);
    await queryRunner.query(`
      ALTER TABLE fare_rules
        ADD CONSTRAINT ck_fare_rules_per_min CHECK (per_min_paisa >= 0),
        ADD CONSTRAINT ck_fare_rules_effective CHECK (effective_to IS NULL OR effective_to >= effective_from)`);
    await queryRunner.query('ALTER TABLE fare_rules DROP CONSTRAINT uq_fare_rules_vehicle_type');
    await queryRunner.query(
      'CREATE UNIQUE INDEX uq_fare_rules_current ON fare_rules (vehicle_type) WHERE effective_to IS NULL',
    );
    await queryRunner.query(
      'CREATE INDEX ix_fare_rules_history ON fare_rules (vehicle_type, effective_from DESC)',
    );
    await queryRunner.query(
      `COMMENT ON COLUMN fare_rules.effective_to IS 'NULL: the current version. Set when an admin change replaces the row'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Keep the current version of each type; the history goes with the columns.
    await queryRunner.query('DELETE FROM fare_rules WHERE effective_to IS NOT NULL');
    await queryRunner.query('DROP INDEX ix_fare_rules_history');
    await queryRunner.query('DROP INDEX uq_fare_rules_current');
    await queryRunner.query(
      'ALTER TABLE fare_rules ADD CONSTRAINT uq_fare_rules_vehicle_type UNIQUE (vehicle_type)',
    );
    await queryRunner.query(`
      ALTER TABLE fare_rules
        DROP CONSTRAINT ck_fare_rules_effective,
        DROP CONSTRAINT ck_fare_rules_per_min,
        DROP COLUMN effective_to,
        DROP COLUMN effective_from,
        DROP COLUMN per_min_paisa`);
  }
}
