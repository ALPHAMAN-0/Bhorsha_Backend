import { createHash } from 'node:crypto';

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
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;

export type DocumentContentType = 'image/jpeg' | 'image/png' | 'application/pdf';

export function isVehiclePaper(type: DriverDocumentType): boolean {
  return VEHICLE_PAPERS.includes(type);
}

/**
 * The real type of the file, from its first bytes. The Content-Type a client sends is not trusted:
 * a renamed .exe must not be stored as a photo.
 */
export function sniffContentType(bytes: Buffer): DocumentContentType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= png.length && png.every((b, i) => bytes[i] === b)) {
    return 'image/png';
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}

/** A file name safe to store and to send back in Content-Disposition: letters, digits, dot, dash, underscore. */
export function safeFileName(name: string | undefined, fallback: string): string {
  const cleaned = (name ?? '')
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '')
    .slice(-120);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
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
