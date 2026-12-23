import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Page } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { inTransaction } from '../../common/transaction.js';
import { Role } from '../identity/entities/user.entity.js';
import {
  checklistOf,
  DOCUMENT_COLUMNS,
  DocumentDecision,
  type DocumentContentType,
  DriverDocumentStatus,
  type DriverDocumentRow,
  isVehiclePaper,
  MAX_DOCUMENT_BYTES,
  safeFileName,
  sha256Hex,
  sniffContentType,
  toDocumentView,
} from './driver-document.js';
import type { ListDocumentsQueryDto } from './dto/list-documents-query.dto.js';
import type { ReviewDocumentDto } from './dto/review-document.dto.js';
import type { UploadDocumentDto } from './dto/upload-document.dto.js';

import type { UploadedFileLike } from '../../common/files/stored-file.js';

export type { UploadedFileLike };

export interface DocumentFile {
  content: Buffer;
  contentType: DocumentContentType;
  fileName: string;
}

/**
 * driver_documents (R6, FR-DR-1): drivers upload their papers, the Admin approves or rejects each
 * one before verifying the driver (PATCH /drivers/:id/verify). A new upload supersedes the previous
 * PENDING copy; an APPROVED copy stays until its replacement is approved.
 */
@Injectable()
export class DriverDocumentsService {
  constructor(private readonly dataSource: DataSource) {}

  async upload(driverId: number, dto: UploadDocumentDto, file: UploadedFileLike | undefined) {
    const content = this.checkFile(file);
    const vehicleId = this.checkPairing(dto);
    const contentType = sniffContentType(content);
    if (!contentType) {
      throw new BadRequestException('The file must be a JPEG, PNG or PDF');
    }
    const fileName = safeFileName(file?.originalname, `${dto.type.toLowerCase()}.${extensionOf(contentType)}`);

    return inTransaction(this.dataSource, async (tx) => {
      // One upload at a time per driver, so two uploads of the same paper can't both stay PENDING.
      const driver = await tx.one(`SELECT user_id FROM driver_profiles WHERE user_id = $1 FOR UPDATE`, [driverId]);
      if (!driver) {
        throw new NotFoundException('Driver profile not found');
      }
      if (vehicleId !== null) {
        const vehicle = await tx.one(
          `SELECT id FROM vehicles WHERE id = $1 AND driver_id = $2 AND deleted_at IS NULL`,
          [vehicleId, driverId],
        );
        if (!vehicle) {
          throw new NotFoundException('Vehicle not found: use one of your own vehicles');
        }
      }
      await tx.rows(
        `UPDATE driver_documents SET status = 'SUPERSEDED'
          WHERE driver_id = $1 AND doc_type = $2 AND vehicle_id IS NOT DISTINCT FROM $3 AND status = 'PENDING'`,
        [driverId, dto.type, vehicleId],
      );
      const row = await tx.one<DriverDocumentRow>(
        `INSERT INTO driver_documents (driver_id, vehicle_id, doc_type, file_name, content_type, size_bytes, sha256, content)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${DOCUMENT_COLUMNS}`,
        [driverId, vehicleId, dto.type, fileName, contentType, content.length, sha256Hex(content), content],
      );
      return toDocumentView(row as DriverDocumentRow);
    });
  }

  /** The driver's own checklist and current papers (superseded copies left out). */
  async listMine(driverId: number) {
    return this.summary(driverId, false);
  }

  /** What the Admin sees before verifying a driver: the checklist and every upload, old ones too. */
  async listForDriver(driverId: number) {
    return this.summary(driverId, true);
  }

  /** The Admin's queue, oldest first so nobody waits forever. */
  async list(query: ListDocumentsQueryDto): Promise<Page<ReturnType<typeof toDocumentView>>> {
    const { page, limit } = query;
    const status = query.status ?? DriverDocumentStatus.PENDING;
    const rows: DriverDocumentRow[] = await this.dataSource.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM driver_documents WHERE status = $1
        ORDER BY created_at, id LIMIT $2 OFFSET $3`,
      [status, limit, (page - 1) * limit],
    );
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM driver_documents WHERE status = $1`,
      [status],
    );
    return { data: rows.map(toDocumentView), meta: { page, limit, total } };
  }

  /** The file: a driver may read only their own; Admin and Support may read any. */
  async fileOf(user: AuthUser, documentId: number): Promise<DocumentFile> {
    const [row]: Array<{ driver_id: number; content: Buffer; content_type: DocumentContentType; file_name: string }> =
      await this.dataSource.query(
        `SELECT driver_id, content, content_type, file_name FROM driver_documents WHERE id = $1`,
        [documentId],
      );
    const staff = user.role === Role.ADMIN || user.role === Role.SUPPORT;
    if (!row || (!staff && row.driver_id !== user.id)) {
      throw new NotFoundException('Document not found'); // 404, not 403: don't confirm someone else's document exists
    }
    return { content: row.content, contentType: row.content_type, fileName: row.file_name };
  }

  async review(actor: AuthUser, documentId: number, dto: ReviewDocumentDto) {
    return inTransaction(this.dataSource, async (tx) => {
      const current = await tx.one<DriverDocumentRow>(
        `SELECT ${DOCUMENT_COLUMNS} FROM driver_documents WHERE id = $1 FOR UPDATE`,
        [documentId],
      );
      if (!current) {
        throw new NotFoundException('Document not found');
      }
      if (current.driver_id === actor.id) {
        throw new ForbiddenException('You cannot review your own document');
      }
      if (current.status !== DriverDocumentStatus.PENDING) {
        throw new ConflictException(`Only a PENDING document can be reviewed; this one is ${current.status}`);
      }
      if (dto.decision === DocumentDecision.APPROVED) {
        // The old approved copy of the same paper is replaced by this one.
        await tx.rows(
          `UPDATE driver_documents SET status = 'SUPERSEDED'
            WHERE driver_id = $1 AND doc_type = $2 AND vehicle_id IS NOT DISTINCT FROM $3 AND status = 'APPROVED'`,
          [current.driver_id, current.doc_type, current.vehicle_id],
        );
      }
      const row = await tx.one<DriverDocumentRow>(
        `UPDATE driver_documents
            SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now()
          WHERE id = $1 AND status = 'PENDING'
         RETURNING ${DOCUMENT_COLUMNS}`,
        [documentId, dto.decision, dto.note ?? null, actor.id],
      );
      return toDocumentView(row as DriverDocumentRow);
    });
  }

  private async summary(driverId: number, withHistory: boolean) {
    const [driver] = await this.dataSource.query(`SELECT user_id FROM driver_profiles WHERE user_id = $1`, [driverId]);
    if (!driver) {
      throw new NotFoundException('Driver profile not found');
    }
    const vehicles: Array<{ id: number; type: string; reg_no: string }> = await this.dataSource.query(
      `SELECT id, type, reg_no FROM vehicles WHERE driver_id = $1 AND deleted_at IS NULL ORDER BY id`,
      [driverId],
    );
    const rows: DriverDocumentRow[] = await this.dataSource.query(
      `SELECT ${DOCUMENT_COLUMNS} FROM driver_documents
        WHERE driver_id = $1 AND ($2::boolean OR status <> 'SUPERSEDED')
        ORDER BY id DESC`,
      [driverId, withHistory],
    );
    const checklist = checklistOf(
      vehicles.map((v) => v.id),
      rows,
    );
    return {
      driver_id: driverId,
      approved: checklist.filter((c) => c.status === DriverDocumentStatus.APPROVED).length,
      required: checklist.length,
      vehicles,
      checklist,
      documents: rows.map(toDocumentView),
    };
  }

  private checkFile(file: UploadedFileLike | undefined): Buffer {
    if (!file?.buffer || file.size === 0) {
      throw new BadRequestException('Attach the document as "file" (multipart/form-data)');
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      throw new PayloadTooLargeException('The file is larger than 2 MB');
    }
    return file.buffer;
  }

  private checkPairing(dto: UploadDocumentDto): number | null {
    if (isVehiclePaper(dto.type)) {
      if (dto.vehicle_id === undefined) {
        throw new BadRequestException(`vehicle_id is required for ${dto.type}`);
      }
      return dto.vehicle_id;
    }
    if (dto.vehicle_id !== undefined) {
      throw new BadRequestException(`${dto.type} belongs to the driver, not to a vehicle: leave vehicle_id out`);
    }
    return null;
  }
}

function extensionOf(contentType: DocumentContentType): string {
  return contentType === 'application/pdf' ? 'pdf' : contentType === 'image/png' ? 'png' : 'jpg';
}
