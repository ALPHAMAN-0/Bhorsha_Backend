import {
  MAX_UPLOAD_BYTES,
  safeFileName,
  sha256Hex,
  sniffContentType,
  type StoredContentType,
} from '../../common/files/stored-file.js';

/** The papers a driver uploads (R6, FR-DR-1). The first two belong to the driver, the rest to a vehicle. */
export enum DriverDocumentType {
  DRIVING_LICENCE = 'DRIVING_LICENCE',
  NATIONAL_ID = 'NATIONAL_ID',
  VEHICLE_REGISTRATION = 'VEHICLE_REGISTRATION',
  FITNESS_CERTIFICATE = 'FITNESS_CERTIFICATE',
  TAX_TOKEN = 'TAX_TOKEN',
}

export enum DriverDocumentStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  /** Replaced by a newer upload of the same paper. */
  SUPERSEDED = 'SUPERSEDED',
}

/** The Admin's answer to a PENDING document. */
export enum DocumentDecision {
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export const DRIVER_PAPERS: readonly DriverDocumentType[] = [
  DriverDocumentType.DRIVING_LICENCE,
  DriverDocumentType.NATIONAL_ID,
];
export const VEHICLE_PAPERS: readonly DriverDocumentType[] = [
  DriverDocumentType.VEHICLE_REGISTRATION,
  DriverDocumentType.FITNESS_CERTIFICATE,
  DriverDocumentType.TAX_TOKEN,
];

/** The largest file the API accepts: 2 MB, the same limit as ck_driver_documents_size. */
/** Uploads share the API's file rules (common/files/stored-file.ts). */
export const MAX_DOCUMENT_BYTES = MAX_UPLOAD_BYTES;

export type DocumentContentType = StoredContentType;

export { safeFileName, sha256Hex, sniffContentType };

export function isVehiclePaper(type: DriverDocumentType): boolean {
  return VEHICLE_PAPERS.includes(type);
}

/** A driver_documents row without the file. */
export interface DriverDocumentRow {
  id: number;
  driver_id: number;
  vehicle_id: number | null;
  doc_type: DriverDocumentType;
  status: DriverDocumentStatus;
  file_name: string;
  content_type: DocumentContentType;
  size_bytes: number;
  sha256: string;
  review_note: string | null;
  reviewed_by: number | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** Every column except the file: what list queries select. */
export const DOCUMENT_COLUMNS = `id, driver_id, vehicle_id, doc_type, status, file_name, content_type, size_bytes,
  sha256, review_note, reviewed_by, reviewed_at, created_at, updated_at`;

export function toDocumentView(row: DriverDocumentRow) {
  return {
    id: row.id,
    driver_id: row.driver_id,
    vehicle_id: row.vehicle_id,
    type: row.doc_type,
    status: row.status,
    file_name: row.file_name,
    content_type: row.content_type,
    size_bytes: row.size_bytes,
    sha256: row.sha256,
    review_note: row.review_note,
    reviewed_by: row.reviewed_by,
    reviewed_at: row.reviewed_at,
    uploaded_at: row.created_at,
  };
}

export interface RequiredPaper {
  type: DriverDocumentType;
  vehicle_id: number | null;
  /** MISSING when nothing was uploaded yet. */
  status: DriverDocumentStatus | 'MISSING';
  document_id: number | null;
  review_note: string | null;
}

/**
 * The checklist the driver app and the Admin see: the driver's two papers plus three per active
 * vehicle, each with its best state (APPROVED beats PENDING beats REJECTED).
 */
export function checklistOf(vehicleIds: number[], rows: DriverDocumentRow[]): RequiredPaper[] {
  const wanted: Array<{ type: DriverDocumentType; vehicle_id: number | null }> = [
    ...DRIVER_PAPERS.map((type) => ({ type, vehicle_id: null })),
    ...vehicleIds.flatMap((vehicleId) => VEHICLE_PAPERS.map((type) => ({ type, vehicle_id: vehicleId }))),
  ];
  const rank: Record<string, number> = { APPROVED: 3, PENDING: 2, REJECTED: 1 };
  return wanted.map(({ type, vehicle_id }) => {
    const best = rows
      .filter((r) => r.doc_type === type && r.vehicle_id === vehicle_id && rank[r.status] !== undefined)
      .sort((a, b) => rank[b.status] - rank[a.status] || b.id - a.id)[0];
    return {
      type,
      vehicle_id,
      status: best?.status ?? 'MISSING',
      document_id: best?.id ?? null,
      review_note: best?.status === DriverDocumentStatus.REJECTED ? best.review_note : null,
    };
  });
}
