import { isStaff, type AuthUser } from '../../common/guards/auth-user.js';
import type { LegRow } from './ride-legs.queries.js';
import { handoverDeadline } from './ride-legs.js';
import type { Point } from './trip-views.js';

/**
 * NONE: the ride never broke down. WAITING: it waits for another driver. TAKEN: another driver
 * took it over. FAILED: nobody did in time, and the ride ended (HANDOVER_FAILED).
 */
export type HandoverStatus = 'NONE' | 'WAITING' | 'TAKEN' | 'FAILED';

export interface HandoverRow {
  ride_id: number;
  status: string;
  vehicle_type: string;
  driver_id: number | null;
  cancel_reason: string | null;
  rider_ids: number[];
}

export interface LegView {
  leg_no: number;
  driver_id: number;
  vehicle_id: number;
  started_at: Date;
  broke_down_at: Date | null;
  breakdown: Point | null;
  note: string | null;
}

export interface HandoverView {
  ride_id: number;
  ride_status: string;
  handover_status: HandoverStatus;
  /** While WAITING: when the ride ends if nobody takes it over. */
  deadline: Date | null;
  seconds_left: number | null;
  /** Each driver of the ride in order; empty when it never broke down. */
  legs: LegView[];
  /** Only in the answer to the breakdown report: how many nearby drivers were told. */
  drivers_told?: number;
}

/** Its riders, every driver who drove it, and staff may see a ride's handover. */
export function maySeeHandover(viewer: AuthUser, ride: HandoverRow, legs: LegRow[]): boolean {
  return (
    isStaff(viewer) ||
    viewer.id === Number(ride.driver_id) ||
    ride.rider_ids.map(Number).includes(viewer.id) ||
    legs.some((leg) => Number(leg.driver_id) === viewer.id)
  );
}

function statusOf(ride: HandoverRow, legs: LegRow[]): HandoverStatus {
  if (legs.length === 0) {
    return 'NONE';
  }
  if (ride.status === 'AWAITING_HANDOVER') {
    return 'WAITING';
  }
  return ride.cancel_reason === 'HANDOVER_FAILED' ? 'FAILED' : 'TAKEN';
}

const toLegView = (row: LegRow): LegView => ({
  leg_no: Number(row.leg_no),
  driver_id: Number(row.driver_id),
  vehicle_id: Number(row.vehicle_id),
  started_at: row.started_at,
  broke_down_at: row.broke_down_at,
  breakdown:
    row.breakdown_lat === null || row.breakdown_lng === null
      ? null
      : { lat: Number(row.breakdown_lat), lng: Number(row.breakdown_lng) },
  note: row.breakdown_note,
});

export function toHandoverView(ride: HandoverRow, legs: LegRow[], now: Date = new Date()): HandoverView {
  const handover_status = statusOf(ride, legs);
  const last = legs[legs.length - 1];
  const deadline =
    handover_status === 'WAITING' && last?.broke_down_at ? handoverDeadline(new Date(last.broke_down_at)) : null;
  return {
    ride_id: Number(ride.ride_id),
    ride_status: ride.status,
    handover_status,
    deadline,
    seconds_left: deadline ? Math.max(0, Math.round((deadline.getTime() - now.getTime()) / 1000)) : null,
    legs: legs.map(toLegView),
  };
}
