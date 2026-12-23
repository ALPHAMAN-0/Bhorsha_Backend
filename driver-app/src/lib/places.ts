import type { Place, Point } from './types';

/**
 * Bhorsha has no maps or address search yet, so a driver picks a known Dhaka place, uses the
 * phone's location or types one. The same list as the rider web.
 */
export const PLACES: readonly Place[] = [
  { label: 'Agargaon', lat: 23.7778, lng: 90.3802 },
  { label: 'Airport (HSIA)', lat: 23.8433, lng: 90.3978 },
  { label: 'Badda', lat: 23.7806, lng: 90.4267 },
  { label: 'Banani', lat: 23.794, lng: 90.4043 },
  { label: 'Bashundhara R/A', lat: 23.8193, lng: 90.4526 },
  { label: 'Dhanmondi 27', lat: 23.7465, lng: 90.376 },
  { label: 'Farmgate', lat: 23.7577, lng: 90.3897 },
  { label: 'Gulshan 1', lat: 23.7782, lng: 90.4182 },
  { label: 'Gulshan 2', lat: 23.7925, lng: 90.4078 },
  { label: 'Jatrabari', lat: 23.7104, lng: 90.434 },
  { label: 'Kamalapur Station', lat: 23.732, lng: 90.426 },
  { label: 'Karwan Bazar', lat: 23.7509, lng: 90.3935 },
  { label: 'Kuril', lat: 23.8135, lng: 90.4245 },
  { label: 'Malibagh', lat: 23.7491, lng: 90.413 },
  { label: 'Mirpur 10', lat: 23.8069, lng: 90.3687 },
  { label: 'Mohakhali', lat: 23.7806, lng: 90.407 },
  { label: 'Mohammadpur', lat: 23.7662, lng: 90.3589 },
  { label: 'Motijheel', lat: 23.733, lng: 90.4172 },
  { label: 'New Market', lat: 23.734, lng: 90.3846 },
  { label: 'Notun Bazar', lat: 23.7979, lng: 90.4234 },
  { label: 'Rampura', lat: 23.7614, lng: 90.4198 },
  { label: 'Sadarghat', lat: 23.7085, lng: 90.411 },
  { label: 'Shahbagh', lat: 23.7387, lng: 90.3958 },
  { label: 'Uttara Sector 7', lat: 23.8728, lng: 90.3984 },
];

/** Farther than this from every known place, a name would mislead. */
const NEAR_KM = 3;

/** Straight-line distance in km. */
export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** "Near Banani" for a rough point, or null when no known place is close. */
export function areaWords(point: Point): string | null {
  const nearest = PLACES.map((place) => ({
    place,
    km: distanceKm(point, place),
  })).sort((a, b) => a.km - b.km)[0];
  return nearest.km <= NEAR_KM ? `Near ${nearest.place.label}` : null;
}

/** The same inside a sentence: "near Banani". */
export function areaInSentence(point: Point): string | null {
  return areaWords(point)?.replace(/^Near/, 'near') ?? null;
}

/** A typed location, or null when it is not one. */
export function typedPoint(lat: string, lng: string): Point | null {
  const point = { lat: Number(lat), lng: Number(lng) };
  const valid =
    lat.trim() !== '' &&
    lng.trim() !== '' &&
    Math.abs(point.lat) <= 90 &&
    Math.abs(point.lng) <= 180;
  return valid ? point : null;
}

/** "250 m" or "3.2 km". */
export function distanceWords(metres: number): string {
  return metres < 1000
    ? `${Math.round(metres)} m`
    : `${(metres / 1000).toFixed(1)} km`;
}

/** The same for the API's kilometres, which have up to three decimals. */
export const kmWords = (km: number) => distanceWords(km * 1000);
