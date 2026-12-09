import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Safer sign-up and login (S5, README §18) and the emergency contact and one device per driver
 * (S6, FR-ID-2 and FR-ID-3).
 *
 * - users.phone_verified_at: when an OTP proved the phone. Accounts made before OTP count as
 *   verified when they were made. users.emergency_contact_*: the person an SOS alerts.
 * - otp_codes: 6-digit codes, stored as an HMAC, valid 5 minutes, at most 5 tries each. A row is
 *   also the record of a send, for the per-phone and per-network limits.
 * - login_failures: wrong passwords by phone and by network (an IPv4 address or an IPv6 /64), for
 *   the login limits. A try is written before its password is checked, so tries sent at the same
 *   moment count against each other.
 * - auth_sessions: one per logged-in device. The access token names its session, so ending a
 *   session (log out, a driver's new device, a password reset, a reused refresh token) ends that
 *   device's access at its next request.
 * - refresh_tokens: stored hashed and used once: each refresh returns a new one, and a token used
 *   twice ends its session. At most one unused token per session. Spent tokens are kept 7 days,
 *   to recognise a replay; sessions nobody refreshed in JWT_REFRESH_TTL_DAYS are removed.
 */
export class Sessions1796630004000 implements MigrationInterface {
  name = 'Sessions1796630004000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE users
        ADD COLUMN phone_verified_at          timestamptz,
        ADD COLUMN emergency_contact_name     varchar(100),
        ADD COLUMN emergency_contact_phone    varchar(16),
        ADD COLUMN emergency_contact_relation varchar(40),
        ADD CONSTRAINT ck_users_emergency_contact CHECK (
          (emergency_contact_name IS NULL) = (emergency_contact_phone IS NULL)
          AND (emergency_contact_relation IS NULL OR emergency_contact_name IS NOT NULL)),
        ADD CONSTRAINT ck_users_emergency_contact_phone CHECK (
          emergency_contact_phone IS NULL OR emergency_contact_phone ~ '^\\+8801[3-9][0-9]{8}$'),
        ADD CONSTRAINT ck_users_emergency_contact_not_self CHECK (
          emergency_contact_phone IS NULL OR emergency_contact_phone <> phone)`);
    await queryRunner.query('UPDATE users SET phone_verified_at = created_at');

    await queryRunner.query(`CREATE TYPE otp_purpose AS ENUM ('SIGN_UP', 'PASSWORD_RESET')`);
    await queryRunner.query(`
      CREATE TABLE otp_codes (
        id           bigint      GENERATED ALWAYS AS IDENTITY,
        phone        varchar(16) NOT NULL,
        purpose      otp_purpose NOT NULL,
        code_hash    char(64)    NOT NULL,
        attempts     smallint    NOT NULL DEFAULT 0,
        requested_ip varchar(45),
        created_at   timestamptz NOT NULL DEFAULT now(),
        expires_at   timestamptz NOT NULL,
        used_at      timestamptz,
        CONSTRAINT pk_otp_codes PRIMARY KEY (id),
        CONSTRAINT ck_otp_codes_attempts CHECK (attempts BETWEEN 0 AND 5),
        CONSTRAINT ck_otp_codes_expiry CHECK (expires_at > created_at)
      )`);
    // The newest code of a phone and purpose; the per-phone send count reads the same index.
    await queryRunner.query('CREATE INDEX ix_otp_codes_phone ON otp_codes (phone, purpose, id)');
    await queryRunner.query(
      'CREATE INDEX ix_otp_codes_ip ON otp_codes (requested_ip, created_at) WHERE requested_ip IS NOT NULL',
    );
    // Rows arrive in time order: a small BRIN index serves the hourly pruning.
    await queryRunner.query('CREATE INDEX ix_otp_codes_created ON otp_codes USING brin (created_at)');

    await queryRunner.query(`
      CREATE TABLE login_failures (
        id         bigint      GENERATED ALWAYS AS IDENTITY,
        phone      varchar(16) NOT NULL,
        ip         varchar(45),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT pk_login_failures PRIMARY KEY (id)
      )`);
    await queryRunner.query('CREATE INDEX ix_login_failures_phone ON login_failures (phone, created_at)');
    await queryRunner.query(
      'CREATE INDEX ix_login_failures_ip ON login_failures (ip, created_at) WHERE ip IS NOT NULL',
    );
    await queryRunner.query('CREATE INDEX ix_login_failures_created ON login_failures USING brin (created_at)');

    await queryRunner.query(`
      CREATE TABLE auth_sessions (
        id             uuid         NOT NULL,
        user_id        integer      NOT NULL,
        device_id      varchar(100),
        device_name    varchar(100),
        user_agent     varchar(300),
        ip             varchar(45),
        created_at     timestamptz  NOT NULL DEFAULT now(),
        last_used_at   timestamptz  NOT NULL DEFAULT now(),
        revoked_at     timestamptz,
        revoked_reason varchar(20),
        CONSTRAINT pk_auth_sessions PRIMARY KEY (id),
        CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_auth_sessions_revoked CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)),
        CONSTRAINT ck_auth_sessions_reason CHECK (
          revoked_reason IN ('LOGOUT', 'OTHER_DEVICE', 'TOKEN_REUSED', 'PASSWORD_RESET', 'DEACTIVATED'))
      )`);
    await queryRunner.query(
      'CREATE INDEX ix_auth_sessions_user_live ON auth_sessions (user_id) WHERE revoked_at IS NULL',
    );
    await queryRunner.query(
      'CREATE INDEX ix_auth_sessions_revoked ON auth_sessions (revoked_at) WHERE revoked_at IS NOT NULL',
    );
    // Live sessions nobody refreshed for long: their refresh tokens have expired.
    await queryRunner.query(
      'CREATE INDEX ix_auth_sessions_idle ON auth_sessions (last_used_at) WHERE revoked_at IS NULL',
    );

    await queryRunner.query(`
      CREATE TABLE refresh_tokens (
        id         bigint      GENERATED ALWAYS AS IDENTITY,
        session_id uuid        NOT NULL,
        token_hash char(64)    NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        used_at    timestamptz,
        CONSTRAINT pk_refresh_tokens PRIMARY KEY (id),
        CONSTRAINT fk_refresh_tokens_session FOREIGN KEY (session_id) REFERENCES auth_sessions (id) ON DELETE CASCADE,
        CONSTRAINT uq_refresh_tokens_hash UNIQUE (token_hash),
        CONSTRAINT ck_refresh_tokens_expiry CHECK (expires_at > created_at)
      )`);
    await queryRunner.query('CREATE INDEX ix_refresh_tokens_session ON refresh_tokens (session_id)');
    // A session has at most one unused refresh token: the one its device holds.
    await queryRunner.query(
      'CREATE UNIQUE INDEX uq_refresh_tokens_live ON refresh_tokens (session_id) WHERE used_at IS NULL',
    );
    // Spent tokens are kept a week, to recognise a replay.
    await queryRunner.query(
      'CREATE INDEX ix_refresh_tokens_spent ON refresh_tokens (used_at) WHERE used_at IS NOT NULL',
    );

    await queryRunner.query(
      `COMMENT ON COLUMN otp_codes.code_hash IS 'HMAC-SHA256 of purpose, phone and code: the code itself is never stored'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN refresh_tokens.token_hash IS 'SHA-256 of the token: the token itself is never stored'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE refresh_tokens');
    await queryRunner.query('DROP TABLE auth_sessions');
    await queryRunner.query('DROP TABLE login_failures');
    await queryRunner.query('DROP TABLE otp_codes');
    await queryRunner.query('DROP TYPE otp_purpose');
    await queryRunner.query(`
      ALTER TABLE users
        DROP CONSTRAINT ck_users_emergency_contact_not_self,
        DROP CONSTRAINT ck_users_emergency_contact_phone,
        DROP CONSTRAINT ck_users_emergency_contact,
        DROP COLUMN emergency_contact_relation,
        DROP COLUMN emergency_contact_phone,
        DROP COLUMN emergency_contact_name,
        DROP COLUMN phone_verified_at`);
  }
}
