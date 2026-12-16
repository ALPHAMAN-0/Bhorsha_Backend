import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { checkUpload, safeFileName, sha256Hex, type UploadedFileLike } from '../../common/files/stored-file.js';
import { type AuthUser, isStaff } from '../../common/guards/auth-user.js';
import type { FileToSend } from '../../common/http/send-file.js';
import { inTransaction } from '../../common/transaction.js';
import { type AuditContext, AuditLogsService } from '../audit/audit-logs.service.js';
import {
  CLOSED_CASE_STATUSES,
  type CaseEvidenceRow,
  EVIDENCE_COLUMNS,
  MAX_EVIDENCE_PER_CASE,
  toEvidenceView,
} from './case-evidence.js';
import type { AddEvidenceDto } from './dto/add-evidence.dto.js';
import { type EvidencePackData, type Party, renderEvidencePack } from './evidence-pack.js';

interface CaseAccessRow {
  id: number;
  reporter_id: number;
  status: string;
}

interface PartyColumns {
  id: number;
  full_name: string;
  role: string;
}

const MAX_HISTORY = 200;
const partyOf = (row: PartyColumns | null | undefined): Party | null =>
  row && row.id !== null ? { id: row.id, name: row.full_name, role: row.role } : null;

/**
 * Complaint evidence and the evidence pack (R12, FR-TS-1/2). The case's reporter and Support /
 * Admin add photos or documents while the case is open, and can list and download them; only an
 * officer can export the whole case as one PDF. Evidence is append-only.
 */
@Injectable()
export class CaseEvidenceService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditLogsService,
  ) {}

  async add(user: AuthUser, caseId: number, dto: AddEvidenceDto, file: UploadedFileLike | undefined) {
    const { bytes, contentType } = checkUpload(file, 'evidence');
    return inTransaction(this.dataSource, async (tx) => {
      // The case row is locked so two uploads at once cannot pass the limit together.
      const found = await tx.one<CaseAccessRow>(
        'SELECT id, reporter_id, status FROM support_cases WHERE id = $1 FOR NO KEY UPDATE',
        [caseId],
      );
      this.assertCanSee(user, found);
      if (CLOSED_CASE_STATUSES.includes(found!.status)) {
        throw new ConflictException(`This case is ${found!.status}: evidence can no longer be added`);
      }
      const held = await tx.one<{ count: number }>('SELECT count(*)::int AS count FROM case_evidence WHERE case_id = $1', [caseId]);
      if ((held?.count ?? 0) >= MAX_EVIDENCE_PER_CASE) {
        throw new ConflictException(`A case holds at most ${MAX_EVIDENCE_PER_CASE} files`);
      }
      const extension = contentType === 'application/pdf' ? 'pdf' : contentType === 'image/png' ? 'png' : 'jpg';
      const row = await tx.one<CaseEvidenceRow>(
        `INSERT INTO case_evidence (case_id, uploaded_by, caption, file_name, content_type, size_bytes, sha256, content)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${EVIDENCE_COLUMNS}`,
        [
          caseId,
          user.id,
          dto.caption ?? null,
          safeFileName(file!.originalname, `evidence.${extension}`),
          contentType,
          bytes.length,
          sha256Hex(bytes),
          bytes,
        ],
      );
      return toEvidenceView(row!);
    });
  }

  async list(user: AuthUser, caseId: number) {
    await this.loadForViewer(user, caseId);
    const rows: CaseEvidenceRow[] = await this.dataSource.query(
      `SELECT ${EVIDENCE_COLUMNS} FROM case_evidence WHERE case_id = $1 ORDER BY id`,
      [caseId],
    );
    return rows.map(toEvidenceView);
  }

  async file(user: AuthUser, caseId: number, evidenceId: number): Promise<FileToSend> {
    await this.loadForViewer(user, caseId);
    const [row]: Array<{ content: Buffer; content_type: string; file_name: string }> = await this.dataSource.query(
      'SELECT content, content_type, file_name FROM case_evidence WHERE id = $1 AND case_id = $2',
      [evidenceId, caseId],
    );
    if (!row) {
      throw new NotFoundException(`Evidence ${evidenceId} not found on case ${caseId}`);
    }
    return { content: row.content, contentType: row.content_type, fileName: row.file_name };
  }

  /**
   * FR-TS-2: the whole case as one PDF, for the officer who reviews it. The export is audited
   * before the file leaves, with the PDF's own SHA-256, so a copy shown later can be matched to it.
   */
  async pack(user: AuthUser, caseId: number, context: AuditContext): Promise<FileToSend> {
    if (!isStaff(user)) {
      throw new ForbiddenException('Only Support / Admin can export an evidence pack');
    }
    const data = await this.packData(user, caseId);
    const content = await renderEvidencePack(data);
    await this.audit.record(this.dataSource.manager, context, 'EVIDENCE_PACK_EXPORTED', 'support_cases', caseId, null, {
      files: data.evidence.length,
      bytes: content.length,
      sha256: sha256Hex(content),
    });
    return { content, contentType: 'application/pdf', fileName: `case-${caseId}-evidence-pack.pdf` };
  }

  private async packData(user: AuthUser, caseId: number): Promise<EvidencePackData> {
    const [row] = await this.dataSource.query(
      `SELECT c.*, json_build_object('id', rep.id, 'full_name', rep.full_name, 'role', rep.role) AS reporter,
              json_build_object('id', sub.id, 'full_name', sub.full_name, 'role', sub.role) AS subject,
              json_build_object('id', asg.id, 'full_name', asg.full_name, 'role', asg.role) AS assigned,
              json_build_object('id', me.id, 'full_name', me.full_name, 'role', me.role) AS officer
         FROM support_cases c
         JOIN users rep ON rep.id = c.reporter_id
         LEFT JOIN users sub ON sub.id = c.subject_id
         LEFT JOIN users asg ON asg.id = c.assigned_to
         JOIN users me ON me.id = $2
        WHERE c.id = $1`,
      [caseId, user.id],
    );
    if (!row) {
      throw new NotFoundException('Case not found');
    }
    const evidence = await this.evidenceWithFiles(caseId);
    return {
      generatedAt: new Date(),
      generatedBy: partyOf(row.officer)!,
      case: {
        id: row.id,
        type: row.type,
        status: row.status,
        description: row.description,
        amountClaimedPaisa: row.amount_claimed_paisa,
        resolution: row.resolution,
        createdAt: row.created_at,
        resolvedAt: row.resolved_at,
        reporter: partyOf(row.reporter)!,
        subject: partyOf(row.subject),
        assignedTo: partyOf(row.assigned),
      },
      ride: row.ride_id ? await this.rideOf(row.ride_id) : null,
      strikes: await this.strikesOf(caseId),
      history: await this.historyOf(caseId, evidence.map((e) => e.id)),
      evidence,
    };
  }

  private async rideOf(rideId: number): Promise<EvidencePackData['ride']> {
    const [ride] = await this.dataSource.query(
      `SELECT r.*, json_build_object('id', d.id, 'full_name', d.full_name, 'role', d.role) AS driver
         FROM rides r LEFT JOIN users d ON d.id = r.driver_id WHERE r.id = $1`,
      [rideId],
    );
    if (!ride) {
      return null;
    }
    const passengers = await this.dataSource.query(
      `SELECT p.*, json_build_object('id', u.id, 'full_name', u.full_name, 'role', u.role) AS rider
         FROM ride_passengers p JOIN users u ON u.id = p.rider_id WHERE p.ride_id = $1 ORDER BY p.id`,
      [rideId],
    );
    return {
      id: ride.id,
      status: ride.status,
      vehicleType: ride.vehicle_type,
      isShared: ride.is_shared,
      driver: partyOf(ride.driver),
      times: [
        ['Booked', ride.created_at],
        ['Accepted', ride.accepted_at],
        ['Started', ride.started_at],
        ['Completed', ride.completed_at],
        ['Cancelled', ride.cancelled_at],
      ],
      cancelReason: ride.cancel_reason,
      passengers: passengers.map((p: Record<string, unknown>) => ({
        rider: partyOf(p.rider as PartyColumns)!,
        status: p.status as string,
        pickup: { lat: Number(p.pickup_lat), lng: Number(p.pickup_lng) },
        drop: { lat: Number(p.drop_lat), lng: Number(p.drop_lng) },
        distanceM: Number(p.distance_m),
        farePaisa: p.locked_fare_paisa as string,
      })),
    };
  }

  private async strikesOf(caseId: number): Promise<EvidencePackData['strikes']> {
    const rows = await this.dataSource.query(
      `SELECT s.*, json_build_object('id', u.id, 'full_name', u.full_name, 'role', u.role) AS person
         FROM strikes s JOIN users u ON u.id = s.user_id WHERE s.case_id = $1 ORDER BY s.id`,
      [caseId],
    );
    return rows.map((s: Record<string, unknown>) => ({
      id: s.id as number,
      user: partyOf(s.person as PartyColumns)!,
      status: s.status as string,
      reason: s.reason as string,
      issuedAt: s.issued_at as Date,
      expiresAt: s.expires_at as Date,
    }));
  }

  /** The case's own audit rows and those of its evidence, oldest first. */
  private async historyOf(caseId: number, evidenceIds: number[]): Promise<EvidencePackData['history']> {
    const rows: Array<{ created_at: Date; action: string; user_id: number | null }> = await this.dataSource.query(
      `SELECT created_at, action, user_id FROM audit_logs
        WHERE (entity = 'support_cases' AND entity_id = $1)
           OR (entity = 'case_evidence' AND entity_id = ANY ($2::varchar[]))
        ORDER BY id LIMIT ${MAX_HISTORY}`,
      [String(caseId), evidenceIds.map(String)],
    );
    return rows.map((r) => ({ at: r.created_at, action: r.action, byUserId: r.user_id }));
  }

  private async evidenceWithFiles(caseId: number): Promise<EvidencePackData['evidence']> {
    const rows = await this.dataSource.query(
      `SELECT e.*, json_build_object('id', u.id, 'full_name', u.full_name, 'role', u.role) AS uploader
         FROM case_evidence e JOIN users u ON u.id = e.uploaded_by WHERE e.case_id = $1 ORDER BY e.id`,
      [caseId],
    );
    return rows.map((e: Record<string, unknown>) => ({
      id: e.id as number,
      fileName: e.file_name as string,
      contentType: e.content_type as string,
      sizeBytes: e.size_bytes as number,
      sha256: String(e.sha256).trim(),
      caption: e.caption as string | null,
      uploadedBy: partyOf(e.uploader as PartyColumns)!,
      createdAt: e.created_at as Date,
      content: e.content as Buffer,
    }));
  }

  private async loadForViewer(user: AuthUser, caseId: number): Promise<CaseAccessRow> {
    const [found]: CaseAccessRow[] = await this.dataSource.query(
      'SELECT id, reporter_id, status FROM support_cases WHERE id = $1',
      [caseId],
    );
    this.assertCanSee(user, found);
    return found;
  }

  /** 404 for a case that does not exist; 403 unless it is the reporter's or the caller is staff. */
  private assertCanSee(user: AuthUser, found: CaseAccessRow | undefined): void {
    if (!found) {
      throw new NotFoundException('Case not found');
    }
    if (found.reporter_id !== user.id && !isStaff(user)) {
      throw new ForbiddenException("Only the case's reporter or Support / Admin can see its evidence");
    }
  }
}
