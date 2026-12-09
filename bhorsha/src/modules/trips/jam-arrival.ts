import { type Point, straightLineMeters } from './trip-views.js';

/** A driver counts as at the drop-off point when a breadcrumb is within this many metres of it. */
export const DROP_RADIUS_M = 150;

export interface Breadcrumb {
  lat: number;
  lng: number;
  recordedAt: Date;
}

/**
 * When the driver actually reached the passenger's drop-off point: the first breadcrumb (saved every
 * ~15 s while the ride runs) within 150 m of it, after the pickup and not after the drop-off.
 * Jam protection measures the trip up to this time, not to the drop-off button, which the driver
 * controls: waiting at the destination must not make a trip look slower. Null when no breadcrumb
 * shows the driver there, and then no jam protection is paid.
 */
export function reachedDropoffAt(
  crumbs: Breadcrumb[],
  dropoff: Point,
  pickedUpAt: Date,
  droppedAt: Date,
): Date | null {
  const from = new Date(pickedUpAt).getTime();
  const to = new Date(droppedAt).getTime();
  let first: number | null = null;
  for (const crumb of crumbs) {
    const time = new Date(crumb.recordedAt).getTime();
    if (!(time >= from && time <= to) || (first !== null && time >= first)) {
      continue;
    }
    if (straightLineMeters({ lat: crumb.lat, lng: crumb.lng }, dropoff) <= DROP_RADIUS_M) {
      first = time;
    }
  }
  return first === null ? null : new Date(first);
}
