import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * idempotency_keys (README §8 "Idempotency", §17): the first request with an Idempotency-Key runs
 * and its answer is kept here for 24 hours; a repeat with the same key and body gets that answer
 * again without running twice. A phone that retries a booking, an accept or a payment over a bad
 * connection therefore never books, accepts or pays twice.
 *
 * Keys belong to a user: two users may pick the same key. request_hash is the SHA-256 of the
 * method, route, path parameters and body, so the same key with a different request is refused.
 * Rows are deleted 24 hours after they were made (IdempotencyService.sweep).
 */
export class IdempotencyKeys1796630001000 implements MigrationInterface {
  name = 'IdempotencyKeys1796630001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE idempotency_keys (
        id            bigint       GENERATED ALWAYS AS IDENTITY,
        user_id       integer      NOT NULL,
        key           varchar(255) NOT NULL,
        method        varchar(10)  NOT NULL,
        route         varchar(200) NOT NULL,
        request_hash  char(64)     NOT NULL,
        status        varchar(12)  NOT NULL DEFAULT 'IN_PROGRESS',
        response_body jsonb,
        created_at    timestamptz  NOT NULL DEFAULT now(),
        completed_at  timestamptz,
        CONSTRAINT pk_idempotency_keys PRIMARY KEY (id),
        CONSTRAINT fk_idempotency_keys_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT uq_idempotency_keys_user_key UNIQUE (user_id, key),
        CONSTRAINT ck_idempotency_keys_status CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
        CONSTRAINT ck_idempotency_keys_completed CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
        CONSTRAINT ck_idempotency_keys_key CHECK (key ~ '^[!-~]{1,255}$'),
        CONSTRAINT ck_idempotency_keys_hash CHECK (request_hash ~ '^[0-9a-f]{64}$')
      )`);
    await queryRunner.query(
      'CREATE INDEX ix_idempotency_keys_created ON idempotency_keys (created_at)',
    );
    await queryRunner.query(
      `COMMENT ON TABLE idempotency_keys IS 'The answer to each Idempotency-Key, kept 24 hours (README section 8)'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE idempotency_keys');
  }
}
