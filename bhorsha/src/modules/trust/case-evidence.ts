/** Complaint evidence (R12, FR-TS-1/2): the rules and the view. */

/** A case holds at most this many files. */
export const MAX_EVIDENCE_PER_CASE = 10;
/** Evidence can be added while the case is open; a decided or withdrawn case is final. */
export const CLOSED_CASE_STATUSES = ['UPHELD', 'DISMISSED', 'WITHDRAWN'];

export interface CaseEvidenceRow {
  id: number;
  case_id: number;
  uploaded_by: number;
  caption: string | null;
  file_name: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  created_at: Date;
}

/** Every column but the file itself. */
export const EVIDENCE_COLUMNS = 'id, case_id, uploaded_by, caption, file_name, content_type, size_bytes, sha256, created_at';

export function toEvidenceView(row: CaseEvidenceRow) {
  return {
    id: row.id,
    case_id: row.case_id,
    caption: row.caption,
    file_name: row.file_name,
    content_type: row.content_type,
    size_bytes: row.size_bytes,
    sha256: row.sha256.trim(),
    uploaded_by: row.uploaded_by,
    created_at: row.created_at,
  };
}
