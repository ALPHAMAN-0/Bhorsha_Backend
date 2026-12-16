import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Driver documents (R6, FR-DR-1): the licence, NID and vehicle papers a driver uploads, and the
 * Admin's decision on each one.
 *
 * The file itself is stored in the row (bytea, at most 2 MB) until object storage is added
 * (README §17). A new upload never overwrites an old one: the previous PENDING copy becomes
 * SUPERSEDED, and an APPROVED copy stays until its replacement is approved. Two partial unique
 * indexes keep at most one PENDING and one APPROVED document per driver, type and vehicle.
 */
export class DriverDocuments1796630014000 implements MigrationInterface {
  name = 'DriverDocuments1796630014000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE driver_documents (
        id            integer       GENERATED ALWAYS AS IDENTITY,
        driver_id     integer       NOT NULL,
        vehicle_id    integer,
        doc_type      varchar(24)   NOT NULL,
        status        varchar(12)   NOT NULL DEFAULT 'PENDING',
        file_name     varchar(120)  NOT NULL,
        content_type  varchar(40)   NOT NULL,
        size_bytes    integer       NOT NULL,
        sha256        char(64)      NOT NULL,
        content       bytea         NOT NULL,
        review_note   varchar(300),
        reviewed_by   integer,
        reviewed_at   timestamptz,
        created_at    timestamptz   NOT NULL DEFAULT now(),
        updated_at    timestamptz   NOT NULL DEFAULT now(),
        CONSTRAINT pk_driver_documents PRIMARY KEY (id),
        CONSTRAINT fk_driver_documents_driver FOREIGN KEY (driver_id)
          REFERENCES driver_profiles (user_id) ON DELETE RESTRICT,
        CONSTRAINT fk_driver_documents_vehicle FOREIGN KEY (vehicle_id)
          REFERENCES vehicles (id) ON DELETE RESTRICT,
        CONSTRAINT fk_driver_documents_reviewed_by FOREIGN KEY (reviewed_by)
          REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_driver_documents_type CHECK (doc_type IN (
          'DRIVING_LICENCE', 'NATIONAL_ID', 'VEHICLE_REGISTRATION', 'FITNESS_CERTIFICATE', 'TAX_TOKEN'
        )),
        CONSTRAINT ck_driver_documents_vehicle CHECK (
          (doc_type IN ('DRIVING_LICENCE', 'NATIONAL_ID')) = (vehicle_id IS NULL)
        ),
        CONSTRAINT ck_driver_documents_status CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED')),
        CONSTRAINT ck_driver_documents_content_type CHECK (content_type IN ('image/jpeg', 'image/png', 'application/pdf')),
        CONSTRAINT ck_driver_documents_size CHECK (size_bytes BETWEEN 1 AND 2097152 AND size_bytes = octet_length(content)),
        CONSTRAINT ck_driver_documents_review CHECK (
          (status IN ('APPROVED', 'REJECTED')) = (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
          OR status = 'SUPERSEDED'
        ),
        CONSTRAINT ck_driver_documents_rejected_note CHECK (status <> 'REJECTED' OR review_note IS NOT NULL)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_driver_documents_one_pending
        ON driver_documents (driver_id, doc_type, coalesce(vehicle_id, 0)) WHERE status = 'PENDING'
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_driver_documents_one_approved
        ON driver_documents (driver_id, doc_type, coalesce(vehicle_id, 0)) WHERE status = 'APPROVED'
    `);
    await queryRunner.query(`CREATE INDEX ix_driver_documents_pending ON driver_documents (created_at) WHERE status = 'PENDING'`);
    await queryRunner.query(`
      CREATE TRIGGER trg_driver_documents_updated_at BEFORE UPDATE ON driver_documents
        FOR EACH ROW EXECUTE FUNCTION set_updated_at()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE driver_documents IS
        'Licence, NID and vehicle papers uploaded by drivers, with the Admin decision (R6, FR-DR-1)'
    `);
    await queryRunner.query(`COMMENT ON COLUMN driver_documents.content IS 'The file, at most 2 MB, until object storage is added'`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS driver_documents`);
  }
}
