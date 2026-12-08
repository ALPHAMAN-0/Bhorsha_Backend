export interface HourRange {
  /** First Dhaka hour of the range, 0 to 23. */
  from: number;
  /** The range ends when this hour starts, 1 to 24. */
  to: number;
}

/** Dhaka rush hours when TRAFFIC_PEAK_HOURS is not set: 7-10 am and 5-9 pm. */
export const DEFAULT_PEAK_HOURS = '7-10,17-21';

/**
 * Reads "7-10,17-21" into hour ranges, or null when the text is not valid. 7-10 means from 07:00 up to
 * (not including) 10:00. Used for the setting itself and for its check at start-up.
 */
export function parsePeakHours(text: unknown): HourRange[] | null {
  if (typeof text !== 'string' || text.trim() === '') {
    return null;
  }
  const ranges: HourRange[] = [];
  for (const part of text.split(',')) {
    const match = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(part);
    if (!match) {
      return null;
    }
    const from = Number(match[1]);
    const to = Number(match[2]);
    if (from > 23 || to < 1 || to > 24 || from >= to) {
      return null;
    }
    ranges.push({ from, to });
  }
  return ranges;
}

export function isPeakHours(text: unknown): boolean {
  return parsePeakHours(text) !== null;
}
