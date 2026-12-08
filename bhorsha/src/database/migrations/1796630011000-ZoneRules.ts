import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Zone rules (S12, README §15, FR-FL-4): an area plus the vehicle types it bans for a time window.
 * DIRECTIVE is a regulatory rule (a holiday motorcycle ban); DEEP_WATER is a confirmed flooded spot.
 * The area is a circle (center + radius) or a simple polygon (JSON array of {lat, lng}), never both.
 * Expiry is enforced at query time (starts_at <= now < ends_at, removed_at is null); a removed rule
 * stays in the table.
 */
export class ZoneRules1796630011000 implements MigrationInterface {
  name = 'ZoneRules1796630011000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE zone_rules (
        id            integer       GENERATED ALWAYS AS IDENTITY,
        kind          varchar(16)   NOT NULL,
        banned_vehicle_types varchar(8)[] NOT NULL,
        center_lat    numeric(9,6),
        center_lng    numeric(9,6),
        radius_m      integer,
        polygon       jsonb,
        starts_at     timestamptz   NOT NULL DEFAULT now(),
        ends_at       timestamptz   NOT NULL,
        reason        varchar(300)  NOT NULL,
        created_by    integer       NOT NULL,
        created_at    timestamptz   NOT NULL DEFAULT now(),
        updated_at    timestamptz   NOT NULL DEFAULT now(),
        removed_at    timestamptz,
        removed_by    integer,
        CONSTRAINT pk_zone_rules PRIMARY KEY (id),
        CONSTRAINT fk_zone_rules_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT fk_zone_rules_removed_by FOREIGN KEY (removed_by) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_zone_rules_kind CHECK (kind IN ('DIRECTIVE', 'DEEP_WATER')),
        CONSTRAINT ck_zone_rules_vehicle_types CHECK (
          cardinality(banned_vehicle_types) > 0 AND banned_vehicle_types <@ ARRAY['BIKE', 'CAR', 'CNG']::varchar[]
        ),
        CONSTRAINT ck_zone_rules_window CHECK (ends_at > starts_at),
        CONSTRAINT ck_zone_rules_shape CHECK (
          (center_lat IS NOT NULL AND center_lng IS NOT NULL AND radius_m IS NOT NULL AND polygon IS NULL)
          OR (center_lat IS NULL AND center_lng IS NULL AND radius_m IS NULL AND polygon IS NOT NULL)
        ),
        CONSTRAINT ck_zone_rules_center CHECK (
          (center_lat IS NULL OR center_lat BETWEEN -90 AND 90) AND (center_lng IS NULL OR center_lng BETWEEN -180 AND 180)
        ),
        CONSTRAINT ck_zone_rules_radius CHECK (radius_m IS NULL OR radius_m BETWEEN 1 AND 50000),
        CONSTRAINT ck_zone_rules_removed CHECK ((removed_at IS NULL) = (removed_by IS NULL))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX ix_zone_rules_live ON zone_rules (ends_at) WHERE removed_at IS NULL`,
    );
    await queryRunner.query(`
      COMMENT ON TABLE zone_rules IS
        'Time-boxed vehicle bans for an area: regulatory directives and confirmed deep water (README §15)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS zone_rules`);
  }
}
