import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The ledger (README §14, S3): who owes whom, in double entry.
 *
 * - ledger_accounts: platform accounts (one row each) and per-user accounts (DRIVER_EARNINGS,
 *   DRIVER_DUES, RIDER_CREDIT, RIDER_DUES). There is no balance column: a balance is the sum of
 *   the account's entries, computed when it is read.
 * - ledger_transfers: one money event (a fare, a payment, a refund...). business_key names the
 *   event ("fare:42"), so posting the same event twice records it once.
 * - ledger_entries: the lines of a transfer. amount_paisa is signed: debit +, credit -.
 *
 * Guarantees in the database, not only in code:
 * - both tables are append-only (a mistake is fixed with a reversing transfer), and a transfer's
 *   lines can only be added in the transaction that created it;
 * - at commit, every transfer has at least two lines and its lines sum to zero (NFR-04).
 *
 * Because of the append-only triggers, TRUNCATE ... CASCADE from users, rides or ride_passengers
 * fails once the ledger has rows: reset a test database with `docker compose down -v` instead.
 */
export class Ledger1796630002000 implements MigrationInterface {
  name = 'Ledger1796630002000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE ledger_account_kind AS ENUM (
        'FARES_HELD', 'DRIVER_EARNINGS', 'DRIVER_DUES', 'PLATFORM_COMMISSION', 'GATEWAY_CLEARING',
        'REFUNDS_PAYABLE', 'RIDER_CREDIT', 'RIDER_DUES', 'JAM_PROTECTION')`);
    await queryRunner.query(`
      CREATE TYPE ledger_transfer_kind AS ENUM (
        'CASH_FARE', 'DIGITAL_FARE', 'PAYMENT_RECEIVED', 'REFUND_DUE', 'REFUND_PAID', 'DUES_PAID',
        'CHANGE_TO_CREDIT', 'CREDIT_USED', 'CANCELLATION_FEE', 'FEES_COLLECTED', 'JAM_PROTECTION',
        'REVERSAL')`);

    await queryRunner.query(`
      CREATE TABLE ledger_accounts (
        id            integer             GENERATED ALWAYS AS IDENTITY,
        kind          ledger_account_kind NOT NULL,
        owner_user_id integer,
        created_at    timestamptz         NOT NULL DEFAULT now(),
        CONSTRAINT pk_ledger_accounts PRIMARY KEY (id),
        CONSTRAINT fk_ledger_accounts_owner FOREIGN KEY (owner_user_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT uq_ledger_accounts_kind_owner UNIQUE NULLS NOT DISTINCT (kind, owner_user_id),
        CONSTRAINT ck_ledger_accounts_owner CHECK (
          (kind IN ('DRIVER_EARNINGS', 'DRIVER_DUES', 'RIDER_CREDIT', 'RIDER_DUES')) = (owner_user_id IS NOT NULL))
      )`);
    await queryRunner.query(`
      INSERT INTO ledger_accounts (kind)
      VALUES ('FARES_HELD'), ('PLATFORM_COMMISSION'), ('GATEWAY_CLEARING'), ('REFUNDS_PAYABLE'), ('JAM_PROTECTION')`);

    await queryRunner.query(`
      CREATE TABLE ledger_transfers (
        id                bigint               GENERATED ALWAYS AS IDENTITY,
        kind              ledger_transfer_kind NOT NULL,
        business_key      varchar(120)         NOT NULL,
        ride_passenger_id integer,
        payment_intent_id integer,
        memo              varchar(300),
        created_by        integer,
        created_at        timestamptz          NOT NULL DEFAULT now(),
        CONSTRAINT pk_ledger_transfers PRIMARY KEY (id),
        CONSTRAINT uq_ledger_transfers_business_key UNIQUE (business_key),
        CONSTRAINT fk_ledger_transfers_passenger FOREIGN KEY (ride_passenger_id) REFERENCES ride_passengers (id) ON DELETE RESTRICT,
        CONSTRAINT fk_ledger_transfers_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE RESTRICT
      )`);
    await queryRunner.query(`
      CREATE TABLE ledger_entries (
        id           bigint      GENERATED ALWAYS AS IDENTITY,
        transfer_id  bigint      NOT NULL,
        account_id   integer     NOT NULL,
        amount_paisa bigint      NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT pk_ledger_entries PRIMARY KEY (id),
        CONSTRAINT fk_ledger_entries_transfer FOREIGN KEY (transfer_id) REFERENCES ledger_transfers (id) ON DELETE RESTRICT,
        CONSTRAINT fk_ledger_entries_account FOREIGN KEY (account_id) REFERENCES ledger_accounts (id) ON DELETE RESTRICT,
        CONSTRAINT ck_ledger_entries_amount CHECK (amount_paisa <> 0)
      )`);
    await queryRunner.query(
      'CREATE INDEX ix_ledger_entries_account ON ledger_entries (account_id, id DESC)',
    );
    await queryRunner.query(
      'CREATE INDEX ix_ledger_entries_transfer ON ledger_entries (transfer_id)',
    );
    await queryRunner.query(
      'CREATE INDEX ix_ledger_transfers_passenger ON ledger_transfers (ride_passenger_id) WHERE ride_passenger_id IS NOT NULL',
    );
    await queryRunner.query(
      'CREATE INDEX ix_ledger_transfers_intent ON ledger_transfers (payment_intent_id) WHERE payment_intent_id IS NOT NULL',
    );

    // Append-only, like audit_logs (42501).
    await queryRunner.query(`
      CREATE FUNCTION ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only: post a reversing transfer instead', TG_TABLE_NAME
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'trg_ledger_append_only', TABLE = TG_TABLE_NAME;
      END $$`);
    for (const table of ['ledger_transfers', 'ledger_entries']) {
      await queryRunner.query(`
        CREATE TRIGGER trg_${table}_append_only BEFORE UPDATE OR DELETE ON ${table}
          FOR EACH ROW EXECUTE FUNCTION ledger_append_only()`);
      await queryRunner.query(`
        CREATE TRIGGER trg_${table}_no_truncate BEFORE TRUNCATE ON ${table}
          FOR EACH STATEMENT EXECUTE FUNCTION ledger_append_only()`);
    }

    // A transfer's lines are written with it: a later transaction can't add a balanced pair to an
    // old transfer. now() is the start time of the current transaction, so only the transaction
    // that created the transfer (created_at = now()) passes.
    await queryRunner.query(`
      CREATE FUNCTION ledger_entry_same_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM ledger_transfers WHERE id = NEW.transfer_id AND created_at = now()) THEN
          RAISE EXCEPTION 'Lines of ledger transfer % can only be added when it is created', NEW.transfer_id
            USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'trg_ledger_entries_same_transaction',
                  TABLE = TG_TABLE_NAME;
        END IF;
        RETURN NEW;
      END $$`);
    await queryRunner.query(`
      CREATE TRIGGER trg_ledger_entries_same_transaction BEFORE INSERT ON ledger_entries
        FOR EACH ROW EXECUTE FUNCTION ledger_entry_same_transaction()`);

    // At commit: every transfer has two or more lines, and they sum to zero. An unbalanced
    // transfer is a bug in the code, not bad input: internal_error (500), not a 409.
    await queryRunner.query(`
      CREATE FUNCTION ledger_transfer_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        transfer bigint;
        total numeric;
        lines integer;
      BEGIN
        -- Separate branches: plpgsql only reads the field of the table that fired.
        IF TG_TABLE_NAME = 'ledger_transfers' THEN
          transfer := NEW.id;
        ELSE
          transfer := NEW.transfer_id;
        END IF;
        SELECT coalesce(sum(amount_paisa), 0), count(*) INTO total, lines
          FROM ledger_entries WHERE transfer_id = transfer;
        IF lines < 2 OR total <> 0 THEN
          RAISE EXCEPTION 'Ledger transfer % does not balance: % lines summing to %', transfer, lines, total
            USING ERRCODE = 'internal_error', CONSTRAINT = 'ck_ledger_transfer_balanced', TABLE = TG_TABLE_NAME;
        END IF;
        RETURN NULL;
      END $$`);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER trg_ledger_entries_balanced AFTER INSERT ON ledger_entries
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_transfer_balanced()`);
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER trg_ledger_transfers_balanced AFTER INSERT ON ledger_transfers
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_transfer_balanced()`);

    await queryRunner.query(`
      CREATE VIEW ledger_balances AS
      SELECT a.id AS account_id, a.kind, a.owner_user_id,
             coalesce(sum(e.amount_paisa), 0)::bigint AS balance_paisa
        FROM ledger_accounts a
        LEFT JOIN ledger_entries e ON e.account_id = a.id
       GROUP BY a.id`);

    await queryRunner.query(
      `COMMENT ON TABLE ledger_transfers IS 'One money event; its ledger_entries sum to zero (README section 14)'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN ledger_entries.amount_paisa IS 'Signed: debit +, credit -'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP VIEW ledger_balances');
    await queryRunner.query('DROP TABLE ledger_entries');
    await queryRunner.query('DROP TABLE ledger_transfers');
    await queryRunner.query('DROP TABLE ledger_accounts');
    await queryRunner.query('DROP FUNCTION ledger_transfer_balanced()');
    await queryRunner.query('DROP FUNCTION ledger_entry_same_transaction()');
    await queryRunner.query('DROP FUNCTION ledger_append_only()');
    await queryRunner.query('DROP TYPE ledger_transfer_kind');
    await queryRunner.query('DROP TYPE ledger_account_kind');
  }
}
