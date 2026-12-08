/** The GPS sanity filter of README §10: bad accuracy, mock locations and impossible speeds. */

export const MAX_ACCURACY_M = 50;
export const MAX_SPEED_KMH = 150;
/**
 * The speed check only compares with a last point this fresh. After a longer silence the
 * driver may really have moved far, and one wrong point must not lock them out for minutes.
 */
export const SPEED_CHECK_WINDOW_MS = 60_000;

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface LastPoint extends GeoPoint {
  /** When the point was recorded. */
  at: Date | number;
}

export interface GpsReading extends GeoPoint {
  accuracyM?: number | null;
  isMock?: boolean | null;
}

/** Great-circle distance in km. */
export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Why a reading is rejected, or null when it is fine. */
export function gpsRejection(
  reading: GpsReading,
  last: LastPoint | null,
  now: number = Date.now(),
): string | null {
  if (reading.isMock === true) {
    return 'Mock locations are not accepted';
  }
  if (reading.accuracyM !== undefined && reading.accuracyM !== null && reading.accuracyM > MAX_ACCURACY_M) {
    return `GPS accuracy of ${reading.accuracyM} m is worse than ${MAX_ACCURACY_M} m`;
  }
  if (last) {
    const lastAt = typeof last.at === 'number' ? last.at : last.at.getTime();
    const elapsedMs = now - lastAt;
    if (elapsedMs >= 0 && elapsedMs <= SPEED_CHECK_WINDOW_MS) {
      // Under a second counts as one second, so two near-identical pings never divide by zero.
      const hours = Math.max(elapsedMs, 1000) / 3_600_000;
      const speed = haversineKm(last, reading) / hours;
      if (speed > MAX_SPEED_KMH) {
        return `Impossible speed: ${Math.round(speed)} km/h from the last location`;
      }
    }
  }
  return null;
}
