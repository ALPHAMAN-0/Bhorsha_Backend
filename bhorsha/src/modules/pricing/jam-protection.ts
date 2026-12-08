/** Jam protection starts when the trip takes more than this many times the predicted time (README section 13). */
export const JAM_THRESHOLD = 1.5;
/** The platform never pays a driver more than this share of the passenger's commission. */
export const JAM_CAP_BPS = 5000;

export interface JamInput {
  /** The prediction locked in the passenger's pricing snapshot at booking. */
  predictedMinutes: unknown;
  /** The per-minute rate locked in the snapshot, in paisa. */
  perMinPaisa: unknown;
  /** Minutes from pickup to drop-off. */
  actualMinutes: number;
  /** The platform's commission on this passenger's fare, in paisa. */
  commissionPaisa: number;
}

const isPositiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * What the platform pays the driver for a jam, in whole paisa (FR-PR-5):
 *   0 unless the actual time is above 1.5 x the predicted time;
 *   otherwise per_min x the minutes beyond that 1.5 x line, capped at 50% of the commission.
 * The rider's price is never touched. Seats booked before S11 have no prediction in their snapshot:
 * they get 0.
 */
export function jamProtectionPaisa(input: JamInput): number {
  if (
    !isPositiveNumber(input.predictedMinutes) ||
    !isPositiveNumber(input.perMinPaisa)
  ) {
    return 0;
  }
  const limitMinutes = input.predictedMinutes * JAM_THRESHOLD;
  const excessMinutes = input.actualMinutes - limitMinutes;
  if (!(excessMinutes > 0)) {
    return 0;
  }
  const cap = Math.floor((input.commissionPaisa * JAM_CAP_BPS) / 10_000);
  return Math.max(0, Math.min(Math.round(input.perMinPaisa * excessMinutes), cap));
}
