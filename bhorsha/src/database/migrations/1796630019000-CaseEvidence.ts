import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Complaint evidence (R12, FR-TS-1/2): photos and documents attached to a support case by its
 * reporter or by Support / Admin. Evidence is append-only (forbid_update_delete, like audit_logs)
 * and keeps the SHA-256 of each file, so the evidence pack can show it was not changed. Files live
 * in Postgres (bytea, at most 2 MB) until object storage exists.
 */
export class CaseEvidence1796630019000 implements MigrationInterface {
  name = 'CaseEvidence1796630019000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE case_evidence (
        id            integer       GENERATED ALWAYS AS IDENTITY,
        case_id       integer       NOT NULL,
        uploaded_by   integer       NOT NULL,
        caption       varchar(300),
        file_name     varchar(120)  NOT NULL,
        content_type  varchar(32)   NOT NULL,
        size_bytes    integer       NOT NULL,
        sha256        char(64)      NOT NULL,
        content       bytea         NOT NULL,
        created_at    timestamptz   NOT NULL DEFAULT now(),
        CONSTRAINT pk_case_evidence PRIMARY KEY (id),
        CONSTRAINT fk_case_evidence_case FOREIGN KEY (case_id) REFERENCES support_cases (id) ON DELETE RESTRICT,
        CONSTRAINT fk_case_evidence_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT ck_case_evidence_type CHECK (content_type IN ('image/jpeg', 'image/png', 'application/pdf')),
        CONSTRAINT ck_case_evidence_size CHECK (size_bytes BETWEEN 1 AND 2097152 AND octet_length(content) = size_bytes),
        CONSTRAINT ck_case_evidence_sha256 CHECK (sha256 ~ '^[0-9a-f]{64}$'),
        CONSTRAINT ck_case_evidence_caption CHECK (caption IS NULL OR char_length(btrim(caption)) >= 1)
      )
    `);
    await queryRunner.query(`CREATE INDEX ix_case_evidence_case ON case_evidence (case_id, id)`);
    await queryRunner.query(`
      CREATE TRIGGER trg_case_evidence_append_only BEFORE UPDATE OR DELETE ON case_evidence
        FOR EACH ROW EXECUTE FUNCTION forbid_update_delete()
    `);
    await queryRunner.query(`
      COMMENT ON TABLE case_evidence IS
        'Photos and documents attached to a support case, append-only, with their SHA-256 (R12, FR-TS-1/2)'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS case_evidence`);
  }
}
