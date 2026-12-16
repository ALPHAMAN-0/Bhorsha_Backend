import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Share prompts (R9, FR-SH-4): on a solo ride the driver asks the rider to open it for sharing.
 * The rider has 60 seconds; no answer counts as a decline, and declining costs nothing. If the
 * rider accepts, the ride becomes shared and the seat's fare drops to shared_fare_paisa at once.
 *
 * One prompt per ride (uq_share_prompts_ride), so a driver can't keep asking a rider who said no.
 */
export class SharePrompts1796630016000 implements MigrationInterface {
  name = 'SharePrompts1796630016000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE share_prompts (
        id                 integer      GENERATED ALWAYS AS IDENTITY,
        ride_id            integer      NOT NULL,
        passenger_id       integer      NOT NULL,
        rider_id           integer      NOT NULL,
        driver_id          integer      NOT NULL,
        status             varchar(10)  NOT NULL DEFAULT 'PENDING',
        solo_fare_paisa    bigint       NOT NULL,
        shared_fare_paisa  bigint       NOT NULL,
        pricing_snapshot   jsonb        NOT NULL,
        expires_at         timestamptz  NOT NULL,
        responded_at       timestamptz,
        created_at         timestamptz  NOT NULL DEFAULT now(),
        updated_at         timestamptz  NOT NULL DEFAULT now(),
        CONSTRAINT pk_share_prompts PRIMARY KEY (id),
        CONSTRAINT uq_share_prompts_ride UNIQUE (ride_id),
        CONSTRAINT fk_share_prompts_ride FOREIGN KEY (ride_id) REFERENCES rides (id) ON DELETE RESTRICT,
        CONSTRAINT fk_share_prompts_passenger FOREIGN KEY (passenger_id) REFERENCES ride_passengers (id) ON DELETE RESTRICT,
        CONSTRAINT fk_share_prompts_rider FOREIGN KEY (rider_id) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT fk_share_prompts_driver FOREIGN KEY (driver_id) REFERENCES driver_profiles (user_id) ON DELETE RESTRICT,
        CONSTRAINT ck_share_prompts_status CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED')),
        CONSTRAINT ck_share_prompts_answered CHECK ((status = 'PENDING') = (responded_at IS NULL)),
        CONSTRAINT ck_share_prompts_fare CHECK (shared_fare_paisa > 0 AND shared_fare_paisa < solo_fare_paisa),
        CONSTRAINT ck_share_prompts_window CHECK (expires_at > created_at),
        CONSTRAINT ck_share_prompts_snapshot CHECK (jsonb_typeof(pricing_snapshot) = 'object')
      )
    `);
    await queryRunner.query(`CREATE INDEX ix_share_prompts_rider ON share_prompts (rider_id, id DESC)`);
    await queryRunner.query(`
      CREATE TRIGGER trg_share_prompts_updated_at BEFORE UPDATE ON share_prompts
        FOR EACH ROW EXECUTE FUNCTION set_updated_at()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE share_prompts IS
        'A driver asking a solo rider to open the ride for sharing; 60 s to answer, no answer is no (R9, FR-SH-4)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS share_prompts`);
  }
}
