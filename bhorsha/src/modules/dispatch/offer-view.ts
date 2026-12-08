import { paisaToTk } from '../../common/money.js';

/** One offer as the SQL returns it (offers joined with the ride and the booking's seat). */
export interface OfferRow {
  offerId: number;
  rideId: number;
  driverId: number;
  round: number;
  sequence: number;
  mode: string;
  priority: boolean;
  expiresAt: Date | string;
  secondsLeft: number | string;
  pickupDistanceM: number;
  etaSeconds: number;
  vehicleType: string;
  isShared: boolean;
  seatsFree: number;
  dropLat: string | number;
  dropLng: string | number;
  tripDistanceM: number;
  farePaisa: number | string;
  predictedMinutes: number | string | null;
}

/** What a driver sees of an offer before accepting (README FR-MA-2). */
export interface OfferView {
  offerId: number;
  rideId: number;
  round: number;
  sequence: number;
  mode: string;
  /** True for a re-dispatch after another driver cancelled. */
  priority: boolean;
  expiresAt: string;
  expiresInSeconds: number;
  vehicleType: string;
  isShared: boolean;
  seatsFree: number;
  /** The drop-off as a rounded area of about 1 km, never the address. */
  destinationArea: { lat: number; lng: number; approximate: true };
  tripDistanceKm: number;
  /** The predicted trip time in minutes; null for a booking made before predictions. */
  predictedMinutes: number | null;
  fareTk: number;
  pickupDistanceKm: number;
  pickupEtaSeconds: number;
}

/** Two decimals of a degree are about 1.1 km of latitude (and 1 km of longitude in Dhaka). */
export const AREA_DECIMALS = 2;

export function roundToArea(degrees: string | number): number {
  const factor = 10 ** AREA_DECIMALS;
  return Math.round(Number(degrees) * factor) / factor;
}

/**
 * The offer for the driver: the fare, the trip's distance and duration, the pickup ETA, and where
 * the trip ends only as a coarse area. Pickup and drop-off coordinates, labels and the rider's
 * name stay out: the exact addresses come only after accepting (the ride itself).
 */
export function toOfferView(row: OfferRow): OfferView {
  const minutes = row.predictedMinutes === null ? null : Number(row.predictedMinutes);
  return {
    offerId: Number(row.offerId),
    rideId: row.rideId,
    round: row.round,
    sequence: row.sequence,
    mode: row.mode,
    priority: row.priority,
    expiresAt: new Date(row.expiresAt).toISOString(),
    expiresInSeconds: Math.max(0, Math.ceil(Number(row.secondsLeft))),
    vehicleType: row.vehicleType,
    isShared: row.isShared,
    seatsFree: row.seatsFree,
    destinationArea: { lat: roundToArea(row.dropLat), lng: roundToArea(row.dropLng), approximate: true },
    tripDistanceKm: Math.round(row.tripDistanceM / 10) / 100,
    predictedMinutes: minutes !== null && Number.isFinite(minutes) ? minutes : null,
    fareTk: paisaToTk(row.farePaisa),
    pickupDistanceKm: Math.round(row.pickupDistanceM / 10) / 100,
    pickupEtaSeconds: row.etaSeconds,
  };
}
