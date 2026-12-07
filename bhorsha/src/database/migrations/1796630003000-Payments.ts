import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Payments through a provider (README §14, S8): bKash tokenized checkout, or the fake provider
 * locally and in tests. Cash fares have no payment; they are settled at drop-off (S3).
 *
 * - payment_intents: one attempt to collect money, for a seat's fare (RIDE_FARE) or a driver's
 *   dues (DRIVER_DUES). PENDING -> SUCCEEDED | FAILED | EXPIRED, then SUCCEEDED -> REFUNDED once
 *   everything is refunded. refunded_paisa counts refunds done or under way. settled_at is set by
 *   the drop-off that settles the seat's fare (S3), whatever paid it.
 * - payment_refunds: each refund of a payment, PENDING until the provider answers.
 * - payment_reconciliations: the nightly check of the day's payments against the provider and
 *   the ledger (FR-PA-5). Its mismatches are the ops tickets.
 *
 * The provider is never called inside a transaction: the intent (or refund) is saved first,
 * then the provider is called, then the result is recorded. PaymentSweepService finishes the
 * ones a crash left behind.
 */
export class Payments1796630003000 implements MigrationInterface {
  name = 'Payments1796630003000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TYPE payment_purpose AS ENUM ('RIDE_FARE', 'DRIVER_DUES')`);
    await queryRunner.query(`CREATE TYPE payment_provider AS ENUM ('FAKE', 'BKASH')`);
    await queryRunner.query(
      `CREATE TYPE payment_status AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED')`,
    );
    await queryRunner.query(`CREATE TYPE refund_status AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED')`);

    await queryRunner.query(`
      CREATE TABLE payment_intents (
        id                integer          GENERATED ALWAYS AS IDENTITY,
        purpose           payment_purpose  NOT NULL,
        payer_user_id     integer          NOT NULL,
        ride_passenger_id integer,
        amount_paisa      bigint           NOT NULL,
        refunded_paisa    bigint           NOT NULL DEFAULT 0,
        provider          payment_provider NOT NULL,
        provider_ref      varchar(100),
        provider_trx_id   varchar(100),
        checkout_url      varchar(1000),
        status            payment_status   NOT NULL DEFAULT 'PENDING',
        failure_reason    varchar(300),
        expires_at        timestamptz      NOT NULL,
        created_at        timestamptz      NOT NULL DEFAULT now(),
        updated_at        timestamptz      NOT NULL DEFAULT now(),
        completed_at      timestamptz,
        settled_at        timestamptz,
        CONSTRAINT pk_payment_intents PRIMARY KEY (id),
        CONSTRAINT fk_payment_intents_payer FOREIGN KEY (payer_user_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT fk_payment_intents_passenger FOREIGN KEY (ride_passenger_id) REFERENCES ride_passengers (id) ON DELETE RESTRICT,
        CONSTRAINT uq_payment_intents_provider_ref UNIQUE (provider, provider_ref),
        CONSTRAINT ck_payment_intents_amount CHECK (amount_paisa > 0),
        CONSTRAINT ck_payment_intents_refunded CHECK (refunded_paisa >= 0 AND refunded_paisa <= amount_paisa),
        CONSTRAINT ck_payment_intents_seat CHECK ((purpose = 'RIDE_FARE') = (ride_passenger_id IS NOT NULL)),
        CONSTRAINT ck_payment_intents_refunded_status CHECK (status <> 'REFUNDED' OR refunded_paisa = amount_paisa),
        CONSTRAINT ck_payment_intents_refund_needs_payment CHECK (refunded_paisa = 0 OR status IN ('SUCCEEDED', 'REFUNDED')),
        CONSTRAINT ck_payment_intents_settled CHECK (settled_at IS NULL OR purpose = 'RIDE_FARE')
      )`);
    // One live payment per seat, and one dues payment under way per driver.
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_payment_intents_live_fare ON payment_intents (ride_passenger_id)
        WHERE purpose = 'RIDE_FARE' AND status IN ('PENDING', 'SUCCEEDED')`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_payment_intents_pending_dues ON payment_intents (payer_user_id)
        WHERE purpose = 'DRIVER_DUES' AND status = 'PENDING'`);
    await queryRunner.query('CREATE INDEX ix_payment_intents_payer ON payment_intents (payer_user_id, id DESC)');
    await queryRunner.query('CREATE INDEX ix_payment_intents_status ON payment_intents (status, id DESC)');
    await queryRunner.query('CREATE INDEX ix_payment_intents_created ON payment_intents (created_at)');
    await queryRunner.query(
      'CREATE INDEX ix_payment_intents_passenger ON payment_intents (ride_passenger_id) WHERE ride_passenger_id IS NOT NULL',
    );
    // Paid seats no drop-off has settled (the seat-refund check), and fares settled lately whose
    // payment may still hold money (the sweep): both stay small however many payments there are.
    await queryRunner.query(`
      CREATE INDEX ix_payment_intents_unsettled ON payment_intents (id)
        WHERE purpose = 'RIDE_FARE' AND status = 'SUCCEEDED' AND settled_at IS NULL`);
    await queryRunner.query(`
      CREATE INDEX ix_payment_intents_settled ON payment_intents (settled_at)
        WHERE purpose = 'RIDE_FARE' AND status = 'SUCCEEDED' AND settled_at IS NOT NULL`);

    // The status flow, and the fields that never change once the intent exists.
    await queryRunner.query(`
      CREATE FUNCTION payment_intents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'payment_intents rows are kept: a payment is a record'
            USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'trg_payment_intents_guard';
        END IF;
        IF NEW.status <> OLD.status AND NOT (
             (OLD.status = 'PENDING' AND NEW.status IN ('SUCCEEDED', 'FAILED', 'EXPIRED'))
          OR (OLD.status = 'SUCCEEDED' AND NEW.status = 'REFUNDED')) THEN
          RAISE EXCEPTION 'A payment can''t go from % to %', OLD.status, NEW.status
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_payment_intents_status_flow';
        END IF;
        IF NEW.purpose <> OLD.purpose OR NEW.payer_user_id <> OLD.payer_user_id
           OR NEW.ride_passenger_id IS DISTINCT FROM OLD.ride_passenger_id
           OR NEW.amount_paisa <> OLD.amount_paisa OR NEW.provider <> OLD.provider
           OR (OLD.provider_ref IS NOT NULL AND NEW.provider_ref IS DISTINCT FROM OLD.provider_ref)
           OR (OLD.settled_at IS NOT NULL AND NEW.settled_at IS DISTINCT FROM OLD.settled_at)
           OR NEW.created_at <> OLD.created_at THEN
          RAISE EXCEPTION 'The purpose, payer, seat, amount, provider and settlement of a payment never change'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_payment_intents_frozen';
        END IF;
        NEW.updated_at := now();
        RETURN NEW;
      END $$`);
    await queryRunner.query(`
      CREATE TRIGGER trg_payment_intents_guard BEFORE UPDATE OR DELETE ON payment_intents
        FOR EACH ROW EXECUTE FUNCTION payment_intents_guard()`);

    await queryRunner.query(`
      CREATE TABLE payment_refunds (
        id                  integer       GENERATED ALWAYS AS IDENTITY,
        payment_intent_id   integer       NOT NULL,
        amount_paisa        bigint        NOT NULL,
        reason              varchar(300)  NOT NULL,
        case_id             integer,
        after_settlement    boolean       NOT NULL,
        status              refund_status NOT NULL DEFAULT 'PENDING',
        provider_refund_ref varchar(100),
        failure_reason      varchar(300),
        requested_by        integer,
        created_at          timestamptz   NOT NULL DEFAULT now(),
        completed_at        timestamptz,
        CONSTRAINT pk_payment_refunds PRIMARY KEY (id),
        CONSTRAINT fk_payment_refunds_intent FOREIGN KEY (payment_intent_id) REFERENCES payment_intents (id) ON DELETE RESTRICT,
        CONSTRAINT fk_payment_refunds_case FOREIGN KEY (case_id) REFERENCES support_cases (id) ON DELETE RESTRICT,
        CONSTRAINT fk_payment_refunds_requested_by FOREIGN KEY (requested_by) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_payment_refunds_amount CHECK (amount_paisa > 0),
        CONSTRAINT ck_payment_refunds_reason CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
        CONSTRAINT ck_payment_refunds_done CHECK ((status = 'PENDING') = (completed_at IS NULL))
      )`);
    await queryRunner.query('CREATE INDEX ix_payment_refunds_intent ON payment_refunds (payment_intent_id)');
    await queryRunner.query(
      `CREATE INDEX ix_payment_refunds_pending ON payment_refunds (created_at) WHERE status = 'PENDING'`,
    );
    await queryRunner.query('CREATE INDEX ix_payment_refunds_case ON payment_refunds (case_id) WHERE case_id IS NOT NULL');
    await queryRunner.query(`
      CREATE FUNCTION payment_refunds_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' OR OLD.status <> 'PENDING' OR NEW.payment_intent_id <> OLD.payment_intent_id
           OR NEW.amount_paisa <> OLD.amount_paisa OR NEW.after_settlement <> OLD.after_settlement
           OR NEW.reason <> OLD.reason OR NEW.case_id IS DISTINCT FROM OLD.case_id
           OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.created_at <> OLD.created_at THEN
          RAISE EXCEPTION 'A refund is a record: only a PENDING refund gets its result'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_payment_refunds_final';
        END IF;
        RETURN NEW;
      END $$`);
    await queryRunner.query(`
      CREATE TRIGGER trg_payment_refunds_guard BEFORE UPDATE OR DELETE ON payment_refunds
        FOR EACH ROW EXECUTE FUNCTION payment_refunds_guard()`);

    await queryRunner.query(`
      CREATE TABLE payment_reconciliations (
        id               integer     GENERATED ALWAYS AS IDENTITY,
        run_date         date        NOT NULL,
        status           varchar(10) NOT NULL DEFAULT 'RUNNING',
        payments_checked integer     NOT NULL DEFAULT 0,
        mismatch_count   integer     NOT NULL DEFAULT 0,
        mismatches       jsonb       NOT NULL DEFAULT '[]',
        error            varchar(500),
        started_at       timestamptz NOT NULL DEFAULT now(),
        finished_at      timestamptz,
        CONSTRAINT pk_payment_reconciliations PRIMARY KEY (id),
        CONSTRAINT uq_payment_reconciliations_date UNIQUE (run_date),
        CONSTRAINT ck_payment_reconciliations_status CHECK (status IN ('RUNNING', 'DONE', 'FAILED'))
      )`);

    await queryRunner.query(`
      ALTER TABLE ledger_transfers
        ADD CONSTRAINT fk_ledger_transfers_intent FOREIGN KEY (payment_intent_id)
          REFERENCES payment_intents (id) ON DELETE RESTRICT`);

    await queryRunner.query(
      `COMMENT ON COLUMN payment_intents.refunded_paisa IS 'Refunds done or under way; failed refunds give it back'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN payment_intents.settled_at IS 'When the drop-off settled the seat''s fare, in cash or with this payment; a payment that goes through later is refunded'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN payment_refunds.after_settlement IS 'The fare had already been shared out at drop-off when the refund was asked'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE ledger_transfers DROP CONSTRAINT fk_ledger_transfers_intent');
    await queryRunner.query('DROP TABLE payment_reconciliations');
    await queryRunner.query('DROP TABLE payment_refunds');
    await queryRunner.query('DROP TABLE payment_intents');
    await queryRunner.query('DROP FUNCTION payment_refunds_guard()');
    await queryRunner.query('DROP FUNCTION payment_intents_guard()');
    await queryRunner.query('DROP TYPE refund_status');
    await queryRunner.query('DROP TYPE payment_status');
    await queryRunner.query('DROP TYPE payment_provider');
    await queryRunner.query('DROP TYPE payment_purpose');
  }
}
