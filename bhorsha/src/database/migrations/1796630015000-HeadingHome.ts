import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * "Heading home" (R8, FR-DR-4): while one is open, dispatch offers the driver only rides that take
 * them towards the place they named. Each row is one use; a driver gets 2 a day (Dhaka time,
 * counted by service_day). A use ends when the driver turns it off or goes offline, or by itself
 * at expires_at (checked in the query, then closed as EXPIRED on the next start).
 */
export class HeadingHome1796630015000 implements MigrationInterface {
  name = 'HeadingHome1796630015000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE heading_home_sessions (
        id           integer       GENERATED ALWAYS AS IDENTITY,
        driver_id    integer       NOT NULL,
        dest_lat     numeric(9,6)  NOT NULL,
        dest_lng     numeric(9,6)  NOT NULL,
        label        varchar(40),
        service_day  date          NOT NULL,
        started_at   timestamptz   NOT NULL DEFAULT now(),
        expires_at   timestamptz   NOT NULL,
        ended_at     timestamptz,
        end_reason   varchar(16),
        created_at   timestamptz   NOT NULL DEFAULT now(),
        updated_at   timestamptz   NOT NULL DEFAULT now(),
        CONSTRAINT pk_heading_home_sessions PRIMARY KEY (id),
        CONSTRAINT fk_heading_home_sessions_driver FOREIGN KEY (driver_id)
          REFERENCES driver_profiles (user_id) ON DELETE RESTRICT,
        CONSTRAINT ck_heading_home_sessions_dest CHECK (dest_lat BETWEEN -90 AND 90 AND dest_lng BETWEEN -180 AND 180),
        CONSTRAINT ck_heading_home_sessions_window CHECK (expires_at > started_at),
        CONSTRAINT ck_heading_home_sessions_end CHECK (
          (ended_at IS NULL) = (end_reason IS NULL)
          AND (end_reason IS NULL OR end_reason IN ('TURNED_OFF', 'WENT_OFFLINE', 'EXPIRED'))
          AND (ended_at IS NULL OR ended_at >= started_at)
        )
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_heading_home_sessions_one_open
        ON heading_home_sessions (driver_id) WHERE ended_at IS NULL
    `);
    await queryRunner.query(`CREATE INDEX ix_heading_home_sessions_driver_day ON heading_home_sessions (driver_id, service_day)`);
    await queryRunner.query(`
      CREATE TRIGGER trg_heading_home_sessions_updated_at BEFORE UPDATE ON heading_home_sessions
        FOR EACH ROW EXECUTE FUNCTION set_updated_at()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE heading_home_sessions IS
        'Each use of the driver''s "heading home" filter: 2 a day, each ends after a while (R8, FR-DR-4)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS heading_home_sessions`);
  }
}
