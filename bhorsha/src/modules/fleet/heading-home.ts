import type { GeoPoint } from '../flood/geometry.js';
import { haversineKm } from '../realtime/gps-filter.js';

/** README FR-DR-4: a driver may turn "heading home" on twice a day (Dhaka time). */
export const HEADING_HOME_DAILY_USES = 2;
/** One use turns itself off after this long, so a forgotten filter can't keep a driver idle. */
export const HEADING_HOME_MINUTES = 120;
/** A drop-off this close to home always fits. */
export const HOME_NEAR_M = 1_000;
/** Otherwise the trip must bring the driver at least this much closer to home... */
export const MIN_PROGRESS_M = 1_000;
/** ...and at least this share of the trip's length must be progress towards home. */
export const MIN_PROGRESS_SHARE = 0.5;

const metres = (a: GeoPoint, b: GeoPoint) => haversineKm(a, b) * 1000;

/**
 * Does a ride from pickup to drop take a driver heading home closer to home? Straight lines until a
 * road router exists (like the rest of matching). It fits when the drop-off is within 1 km of home,
 * or when the trip brings the driver at least 1 km closer to home and at least half of its length
 * is progress towards home (so a long trip that ends a little closer, but mostly sideways, doesn't).
 */
export function headsHome(pickup: GeoPoint, drop: GeoPoint, home: GeoPoint): boolean {
  const dropToHome = metres(drop, home);
  if (dropToHome <= HOME_NEAR_M) {
    return true;
  }
  const progress = metres(pickup, home) - dropToHome;
  return progress >= MIN_PROGRESS_M && progress >= MIN_PROGRESS_SHARE * metres(pickup, drop);
}

export enum HeadingHomeEnd {
  TURNED_OFF = 'TURNED_OFF',
  WENT_OFFLINE = 'WENT_OFFLINE',
  EXPIRED = 'EXPIRED',
}

export interface HeadingHomeRow {
  id: number;
  driver_id: number;
  dest_lat: string;
  dest_lng: string;
  label: string | null;
  service_day: string;
  started_at: Date;
  expires_at: Date;
  ended_at: Date | null;
  end_reason: HeadingHomeEnd | null;
}

export function toHeadingHomeView(row: HeadingHomeRow) {
  return {
    id: row.id,
    lat: Number(row.dest_lat),
    lng: Number(row.dest_lng),
    label: row.label,
    started_at: row.started_at,
    expires_at: row.expires_at,
    ended_at: row.ended_at,
    end_reason: row.end_reason,
  };
}
