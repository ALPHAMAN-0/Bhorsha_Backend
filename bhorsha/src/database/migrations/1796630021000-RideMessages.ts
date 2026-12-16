import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * In-app chat with masked contact (R14, FR-TR-4, ADR-012). Each seat has its own thread: the rider
 * and the ride's driver; co-riders on a shared ride never see each other's messages. Phone numbers
 * and email addresses are hidden before a message is stored, so the raw contact is never kept.
 * Messages are append-only (forbid_update_delete), so a complaint can rely on them.
 */
export class RideMessages1796630021000 implements MigrationInterface {
  name = 'RideMessages1796630021000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE ride_messages (
        id          integer       GENERATED ALWAYS AS IDENTITY,
        ride_id     integer       NOT NULL,
        rider_id    integer       NOT NULL,
        sender_id   integer       NOT NULL,
        body        varchar(500)  NOT NULL,
        masked      boolean       NOT NULL DEFAULT false,
        created_at  timestamptz   NOT NULL DEFAULT now(),
        CONSTRAINT pk_ride_messages PRIMARY KEY (id),
        CONSTRAINT fk_ride_messages_ride FOREIGN KEY (ride_id) REFERENCES rides (id) ON DELETE RESTRICT,
        CONSTRAINT fk_ride_messages_rider FOREIGN KEY (rider_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT fk_ride_messages_sender FOREIGN KEY (sender_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_ride_messages_body CHECK (char_length(btrim(body)) >= 1)
      )
    `);
    await queryRunner.query(`CREATE INDEX ix_ride_messages_thread ON ride_messages (ride_id, rider_id, id)`);
    await queryRunner.query(`
      CREATE TRIGGER trg_ride_messages_append_only BEFORE UPDATE OR DELETE ON ride_messages
        FOR EACH ROW EXECUTE FUNCTION forbid_update_delete()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE ride_messages IS
        'Chat between a rider and the ride''s driver, one thread per seat, contacts hidden, append-only (R14, FR-TR-4)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ride_messages`);
  }
}
