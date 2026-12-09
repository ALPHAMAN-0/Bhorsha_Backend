import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Automatic suspension (S7, FR-TS-3, README §16): 3 counted strikes suspend a user for 7 days.
 * A strike counts while it is ACTIVE, not expired and not under a pending appeal.
 *
 * - suspensions: one row per suspension the strikes caused. users.suspended_until stays the
 *   value every check reads; this table says why it was set and keeps the value it replaced
 *   (previous_until, say an admin's longer suspension), so lifting it restores that value.
 * - suspension_strikes: the counted strikes behind each suspension. A strike can start a
 *   suspension once: an appeal of it that is rejected later does not suspend the user again.
 *
 * Lifting: when a strike behind a live suspension is revoked or overturned and the user is left
 * with fewer than 3 active strikes, the suspension ends at once (lifted_at, lifted_reason).
 */
export class Suspensions1796630005000 implements MigrationInterface {
  name = 'Suspensions1796630005000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE suspensions (
        id             bigint      GENERATED ALWAYS AS IDENTITY,
        user_id        integer     NOT NULL,
        reason         varchar(20) NOT NULL DEFAULT 'STRIKES',
        strike_count   smallint    NOT NULL,
        starts_at      timestamptz NOT NULL DEFAULT now(),
        ends_at        timestamptz NOT NULL,
        previous_until timestamptz,
        lifted_at      timestamptz,
        lifted_reason  varchar(20),
        CONSTRAINT pk_suspensions PRIMARY KEY (id),
        CONSTRAINT fk_suspensions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_suspensions_reason CHECK (reason IN ('STRIKES')),
        CONSTRAINT ck_suspensions_strike_count CHECK (strike_count >= 3),
        CONSTRAINT ck_suspensions_window CHECK (ends_at > starts_at),
        CONSTRAINT ck_suspensions_previous CHECK (previous_until IS NULL OR previous_until > starts_at),
        CONSTRAINT ck_suspensions_lifted CHECK ((lifted_at IS NULL) = (lifted_reason IS NULL)),
        CONSTRAINT ck_suspensions_lifted_reason
          CHECK (lifted_reason IS NULL OR lifted_reason IN ('STRIKE_REVOKED', 'APPEAL_ACCEPTED')),
        CONSTRAINT ck_suspensions_lifted_at CHECK (lifted_at IS NULL OR lifted_at >= starts_at)
      )
    `);
    await queryRunner.query(`CREATE INDEX ix_suspensions_user ON suspensions (user_id, id DESC)`);
    await queryRunner.query(
      `CREATE INDEX ix_suspensions_unlifted ON suspensions (ends_at DESC) WHERE lifted_at IS NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE suspension_strikes (
        suspension_id bigint  NOT NULL,
        strike_id     integer NOT NULL,
        CONSTRAINT pk_suspension_strikes PRIMARY KEY (suspension_id, strike_id),
        CONSTRAINT fk_suspension_strikes_suspension
          FOREIGN KEY (suspension_id) REFERENCES suspensions (id) ON DELETE CASCADE,
        CONSTRAINT fk_suspension_strikes_strike
          FOREIGN KEY (strike_id) REFERENCES strikes (id) ON DELETE RESTRICT
      )
    `);
    await queryRunner.query(`CREATE INDEX ix_suspension_strikes_strike ON suspension_strikes (strike_id)`);

    await queryRunner.query(`
      COMMENT ON TABLE suspensions IS
        'Suspensions caused by strikes (README §16). users.suspended_until is the value checks read.'
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN suspensions.previous_until IS
        'users.suspended_until before this suspension, if it was later than now; restored on lifting'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // The tables are the record of why users.suspended_until was set: before they go, undo what
    // the suspensions caused, so a revert never leaves a user suspended with no record. A value
    // later than every suspension (set by an admin afterwards) is kept.
    await queryRunner.query(`
      UPDATE users u
         SET suspended_until = (
               SELECT min(x.previous_until) FROM suspensions x WHERE x.user_id = u.id AND x.lifted_at IS NULL
             )
       WHERE EXISTS (SELECT 1 FROM suspensions x WHERE x.user_id = u.id AND x.lifted_at IS NULL)
         AND u.suspended_until <= (
               SELECT max(x.ends_at) FROM suspensions x WHERE x.user_id = u.id AND x.lifted_at IS NULL
             )
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS suspension_strikes`);
    await queryRunner.query(`DROP TABLE IF EXISTS suspensions`);
  }
}
