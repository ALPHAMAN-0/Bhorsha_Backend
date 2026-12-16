import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Flood reports from riders and drivers (R11, FR-FL-1/3, README §15 "Confirmation rule"). A report
 * is a deep-water sighting at a point; people within 500 m confirm or deny it during its first
 * hour. It blocks bikes once confirmed (3 distinct people net of denials, the reporter included,
 * or one trusted reporter) and stops by itself at expires_at (3 hours). An Admin can remove a false
 * one; the row stays for the record.
 */
export class FloodReports1796630018000 implements MigrationInterface {
  name = 'FloodReports1796630018000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE flood_reports (
        id              integer       GENERATED ALWAYS AS IDENTITY,
        reporter_id     integer       NOT NULL,
        lat             numeric(9,6)  NOT NULL,
        lng             numeric(9,6)  NOT NULL,
        note            varchar(120),
        trusted         boolean       NOT NULL DEFAULT false,
        expires_at      timestamptz   NOT NULL,
        removed_at      timestamptz,
        removed_by      integer,
        removal_reason  varchar(500),
        created_at      timestamptz   NOT NULL DEFAULT now(),
        updated_at      timestamptz   NOT NULL DEFAULT now(),
        CONSTRAINT pk_flood_reports PRIMARY KEY (id),
        CONSTRAINT fk_flood_reports_reporter FOREIGN KEY (reporter_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT fk_flood_reports_removed_by FOREIGN KEY (removed_by) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_flood_reports_point CHECK (lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180),
        CONSTRAINT ck_flood_reports_window CHECK (expires_at > created_at),
        CONSTRAINT ck_flood_reports_note CHECK (note IS NULL OR char_length(btrim(note)) >= 1),
        CONSTRAINT ck_flood_reports_removal CHECK (
          (removed_at IS NULL) = (removed_by IS NULL)
          AND (removed_at IS NULL) = (removal_reason IS NULL)
          AND (removal_reason IS NULL OR char_length(btrim(removal_reason)) >= 3)
        )
      )
    `);
    await queryRunner.query(`CREATE INDEX ix_flood_reports_live ON flood_reports (expires_at) WHERE removed_at IS NULL`);
    await queryRunner.query(`CREATE INDEX ix_flood_reports_reporter ON flood_reports (reporter_id, created_at)`);
    await queryRunner.query(`
      CREATE TRIGGER trg_flood_reports_updated_at BEFORE UPDATE ON flood_reports
        FOR EACH ROW EXECUTE FUNCTION set_updated_at()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE flood_reports IS
        'Deep water seen by a rider or driver: blocks bikes once confirmed, for 3 hours (R11, FR-FL-1/3)'
    `);

    await queryRunner.query(`
      CREATE TABLE flood_votes (
        id          integer       GENERATED ALWAYS AS IDENTITY,
        report_id   integer       NOT NULL,
        voter_id    integer       NOT NULL,
        vote        varchar(8)    NOT NULL,
        voter_lat   numeric(9,6)  NOT NULL,
        voter_lng   numeric(9,6)  NOT NULL,
        distance_m  integer       NOT NULL,
        created_at  timestamptz   NOT NULL DEFAULT now(),
        CONSTRAINT pk_flood_votes PRIMARY KEY (id),
        CONSTRAINT fk_flood_votes_report FOREIGN KEY (report_id) REFERENCES flood_reports (id) ON DELETE RESTRICT,
        CONSTRAINT fk_flood_votes_voter FOREIGN KEY (voter_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_flood_votes_vote CHECK (vote IN ('CONFIRM', 'DENY')),
        CONSTRAINT ck_flood_votes_point CHECK (voter_lat BETWEEN -90 AND 90 AND voter_lng BETWEEN -180 AND 180),
        CONSTRAINT ck_flood_votes_near CHECK (distance_m BETWEEN 0 AND 500)
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX uq_flood_votes_one_per_user ON flood_votes (report_id, voter_id)`);
    await queryRunner.query(`
      COMMENT ON TABLE flood_votes IS
        'Confirm or deny votes on a flood report, one per person, cast within 500 m in its first hour (R11)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS flood_votes`);
    await queryRunner.query(`DROP TABLE IF EXISTS flood_reports`);
  }
}
