import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * SOS by SMS (R15, FR-TR-5): each SOS is recorded, with the live-tracking link sent to the sender's
 * emergency contact. Only the SHA-256 of the link's token is kept, so the table cannot be used to
 * open anyone's tracking page. The link works for a few hours, then answers 410.
 */
export class SosEvents1796630022000 implements MigrationInterface {
  name = 'SosEvents1796630022000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE sos_events (
        id                   integer      GENERATED ALWAYS AS IDENTITY,
        user_id              integer      NOT NULL,
        ride_id              integer,
        lat                  geo_lat,
        lng                  geo_lng,
        tracking_token_hash  char(64)     NOT NULL,
        tracking_expires_at  timestamptz  NOT NULL,
        sms_status           varchar(12)  NOT NULL DEFAULT 'PENDING',
        sms_to_masked        varchar(20),
        email_status         varchar(12)  NOT NULL DEFAULT 'PENDING',
        created_at           timestamptz  NOT NULL DEFAULT now(),
        updated_at           timestamptz  NOT NULL DEFAULT now(),
        CONSTRAINT pk_sos_events PRIMARY KEY (id),
        CONSTRAINT fk_sos_events_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT fk_sos_events_ride FOREIGN KEY (ride_id) REFERENCES rides (id) ON DELETE RESTRICT,
        CONSTRAINT uq_sos_events_tracking_token UNIQUE (tracking_token_hash),
        CONSTRAINT ck_sos_events_point CHECK ((lat IS NULL) = (lng IS NULL)),
        CONSTRAINT ck_sos_events_token CHECK (tracking_token_hash ~ '^[0-9a-f]{64}$'),
        CONSTRAINT ck_sos_events_expiry CHECK (tracking_expires_at > created_at),
        CONSTRAINT ck_sos_events_sms CHECK (sms_status IN ('PENDING', 'SENT', 'FAILED', 'NO_CONTACT')),
        CONSTRAINT ck_sos_events_sms_to CHECK ((sms_to_masked IS NULL) = (sms_status IN ('PENDING', 'NO_CONTACT'))),
        CONSTRAINT ck_sos_events_email CHECK (email_status IN ('PENDING', 'SENT', 'FAILED'))
      )
    `);
    await queryRunner.query(`CREATE INDEX ix_sos_events_user ON sos_events (user_id, id DESC)`);
    await queryRunner.query(`CREATE INDEX ix_sos_events_ride ON sos_events (ride_id) WHERE ride_id IS NOT NULL`);
    await queryRunner.query(`
      CREATE TRIGGER trg_sos_events_updated_at BEFORE UPDATE ON sos_events
        FOR EACH ROW EXECUTE FUNCTION set_updated_at()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE sos_events IS
        'Each SOS, with how its SMS and email went and the hash of its live-tracking link (R15, FR-TR-5)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS sos_events`);
  }
}
