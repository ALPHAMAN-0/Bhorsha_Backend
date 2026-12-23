import type { PaperItem, PaperStatus, PaperType, Vehicle } from './types';

const PAPER_NAMES: Record<PaperType, string> = {
  DRIVING_LICENCE: 'Driving licence',
  NATIONAL_ID: 'National ID card',
  VEHICLE_REGISTRATION: 'Registration paper',
  FITNESS_CERTIFICATE: 'Fitness certificate',
  TAX_TOKEN: 'Tax token',
};

export function paperName(type: PaperType): string {
  return PAPER_NAMES[type] ?? type;
}

const STATUS_WORDS: Record<PaperStatus, string> = {
  MISSING: 'Needed',
  PENDING: 'Being checked',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};

export function paperStatusWords(status: PaperStatus): string {
  return STATUS_WORDS[status] ?? status;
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
