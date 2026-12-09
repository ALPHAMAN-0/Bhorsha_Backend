import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * request_logs: one row for every API request, written by the audit module's request-log
 * middleware. Officers read it on a case (GET /cases/:id/logs) and in GET /request-logs, and
 * the reference code a user sees with an error (its requestId) finds the row.
 *
 * It stores no request or response bodies, query strings or headers: those can hold passwords,
 * pickup PINs, tokens, phone numbers and locations. Rows never change, and the API deletes them
 * after REQUEST_LOG_RETENTION_DAYS (90 by default).
 *
 * user_id and ride_id have no foreign keys on purpose: saving a log must never fail or wait on
 * another table, and users and rides are never deleted anyway.
 *
 * Grows by one row per request. Past a few million rows, replace it with a table partitioned
 * by created_at, whose old partitions are dropped instead of deleted (writes can move to the new
 * table at once: the old one only has to live out its retention period).
 */
export class RequestLogs1796282598000 implements MigrationInterface {
  name = 'RequestLogs1796282598000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE request_logs (
        id            bigint       GENERATED ALWAYS AS IDENTITY,
        request_id    uuid         NOT NULL,
        created_at    timestamptz  NOT NULL DEFAULT now(),
        user_id       integer,
        method        varchar(10)  NOT NULL,
        route         varchar(200),
        path          varchar(500) NOT NULL,
        ride_id       integer,
        status        smallint     NOT NULL,
        duration_ms   integer      NOT NULL,
        error_code    varchar(64),
        error_message varchar(300),
        ip_address    inet,
        user_agent    varchar(200),
        CONSTRAINT pk_request_logs PRIMARY KEY (id),
        CONSTRAINT ck_request_logs_status CHECK (status BETWEEN 100 AND 599),
        CONSTRAINT ck_request_logs_duration CHECK (duration_ms >= 0)
      )`);

    // A user's reference code; a person's or a ride's requests, newest first (like audit_logs);
    // failed requests; retention and date filters.
    await queryRunner.query(`CREATE INDEX ix_request_logs_request ON request_logs (request_id)`);
    await queryRunner.query(
      `CREATE INDEX ix_request_logs_user ON request_logs (user_id, id DESC) WHERE user_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX ix_request_logs_ride ON request_logs (ride_id, id DESC) WHERE ride_id IS NOT NULL`,
    );
    await queryRunner.query(`CREATE INDEX ix_request_logs_errors ON request_logs (id DESC) WHERE status >= 400`);
    await queryRunner.query(`CREATE INDEX ix_request_logs_created ON request_logs (created_at)`);
    // The retention job deletes a little every 6 hours: vacuum after 2% dead rows, not the default 20%.
    await queryRunner.query(
      `ALTER TABLE request_logs SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02)`,
    );

    // Like audit_logs, a row is never edited. Unlike audit_logs, DELETE stays allowed: the
    // retention job deletes the rows older than REQUEST_LOG_RETENTION_DAYS.
    await queryRunner.query(`
      CREATE FUNCTION request_logs_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'request_logs rows never change'
          USING ERRCODE = '42501', CONSTRAINT = 'trg_request_logs_no_update';
      END $$`);
    await queryRunner.query(`
      CREATE TRIGGER trg_request_logs_no_update BEFORE UPDATE ON request_logs
      FOR EACH STATEMENT EXECUTE FUNCTION request_logs_no_update()`);

    await queryRunner.query(
      `COMMENT ON TABLE request_logs IS 'Every API request: who, what, which ride, the answer and how long it took. No bodies, query strings or headers. Never updated; deleted after the retention period.'`,
    );
    const comments: Record<string, string> = {
      request_id: 'The X-Request-Id header and meta.requestId of the response; also audit_logs.request_id',
      created_at: 'When the API received the request',
      user_id: 'The logged-in user (no FK on purpose); NULL before login or when the token was refused',
      route: 'The matched route pattern, e.g. /api/v1/rides/:id/cancel; NULL when no route matched (404)',
      path: 'The path that was called, without the query string; parts that are not words or numeric IDs show as :x',
      ride_id: "The ride a logged-in user's request was about (path, accepted body or answer); NULL when none (no FK on purpose)",
      status: 'HTTP status sent; 499 when the client went away before the answer',
      error_code: 'error.code of the error answer, e.g. VALIDATION_FAILED',
      error_message: 'error.message the client was shown, cut to 300 characters',
    };
    for (const [column, text] of Object.entries(comments)) {
      await queryRunner.query(`COMMENT ON COLUMN request_logs.${column} IS '${text.replaceAll("'", "''")}'`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS request_logs`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS request_logs_no_update()`);
  }
}
