import { formatDay } from './messages';
import type {
  PaperFile,
  PaperItem,
  PaperStatus,
  PaperType,
  Vehicle,
} from './types';

const PAPER_NAMES: Record<PaperType, string> = {
  DRIVING_LICENCE: 'Driving licence',
  NATIONAL_ID: 'National ID',
  VEHICLE_REGISTRATION: 'Vehicle registration',
  FITNESS_CERTIFICATE: 'Fitness certificate',
  TAX_TOKEN: 'Tax token',
};

export function paperName(type: PaperType): string {
  return PAPER_NAMES[type] ?? type;
}

const STATUS_WORDS: Record<PaperStatus, string> = {
  MISSING: 'Needed',
  PENDING: 'In review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};

export function paperStatusWords(status: PaperStatus): string {
  return STATUS_WORDS[status] ?? status;
}

/** The name inside a sentence: "tax token", but "National ID". */
export function paperInSentence(type: PaperType): string {
  const name = paperName(type);
  return type === 'NATIONAL_ID' ? name : name.toLowerCase();
}

/** The small line under a paper's name. Null when the API did not list its file. */
export function paperDetail(
  item: PaperItem,
  files: PaperFile[],
): string | null {
  if (item.status === 'MISSING') {
    return 'Not sent yet';
  }
  const file = files.find((f) => f.id === item.document_id);
  if (!file) {
    return null;
  }
  return item.status !== 'PENDING' && file.reviewed_at
    ? `Checked ${formatDay(file.reviewed_at)}`
    : `Sent ${formatDay(file.uploaded_at)}`;
}

/** The paper to ask for next: a rejected one before one that was never sent. */
export function nextPaper(checklist: PaperItem[]): PaperItem | null {
  return (
    checklist.find((item) => item.status === 'REJECTED') ??
    checklist.find((item) => item.status === 'MISSING') ??
    null
  );
}

/** What the page says at the top when the Bhorsha team turned something down. */
export function rejectedNews(
  checklist: PaperItem[],
): { title: string; text: string } | null {
  const rejected = checklist.filter((item) => item.status === 'REJECTED');
  if (rejected.length === 0) {
    return null;
  }
  if (rejected.length > 1) {
    return {
      title: `${rejected.length} documents rejected`,
      text: 'Open each one to see why, and send a new photo.',
    };
  }
  return {
    title: `${paperName(rejected[0].type)} rejected`,
    text: rejected[0].review_note ?? 'Send a clear new photo.',
  };
}

export interface PaperGroup {
  key: string;
  title: string;
  items: PaperItem[];
}

/** The checklist as the driver thinks of it: their own papers, then each vehicle's. */
export function paperGroups(
  checklist: PaperItem[],
  vehicles: Vehicle[],
): PaperGroup[] {
  const groups = new Map<number | null, PaperItem[]>();
  for (const item of checklist) {
    groups.set(item.vehicle_id, [...(groups.get(item.vehicle_id) ?? []), item]);
  }
  return [...groups].map(([vehicleId, items]) => ({
    key: String(vehicleId ?? 'me'),
    title:
      vehicleId === null
        ? 'Your papers'
        : (vehicles.find((v) => v.id === vehicleId)?.regNo ??
          `Vehicle ${vehicleId}`),
    items,
  }));
}

/** The size a photo is shrunk to so it fits: longest side at most `max`, never made bigger. */
export function fitWithin(
  width: number,
  height: number,
  max: number,
): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}
