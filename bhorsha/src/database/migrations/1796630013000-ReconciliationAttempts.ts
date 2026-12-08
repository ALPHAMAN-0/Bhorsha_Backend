import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Backoff for the nightly payment check: payment_reconciliations.attempts counts how many times a
 * day was claimed (the first run is 1). A day that keeps failing is tried again after 30 minutes,
 * then 1 h, 2 h ... up to 6 h, instead of re-running all its checks on every hourly tick.
 */
export class ReconciliationAttempts1796630013000 implements MigrationInterface {
  name = 'ReconciliationAttempts1796630013000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payment_reconciliations
        ADD COLUMN attempts integer NOT NULL DEFAULT 1,
        ADD CONSTRAINT ck_payment_reconciliations_attempts CHECK (attempts >= 1)`);
    await queryRunner.query(
      `COMMENT ON COLUMN payment_reconciliations.attempts IS 'How many times this day was claimed; drives the retry backoff of a failing day'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE payment_reconciliations
        DROP CONSTRAINT IF EXISTS ck_payment_reconciliations_attempts,
        DROP COLUMN IF EXISTS attempts`);
  }
}
