import { randomInt } from 'node:crypto';
import { type AuthUser, isStaff } from '../../common/guards/auth-user.js';
import { paisaToTk } from '../../common/money.js';
import type { SeatPayment } from '../ledger/ledger.service.js';

/**
 * Row shapes as raw SQL returns them (parseInt8 is on, so bigint is a number;
 * numeric coordinates come back as strings), and the API views built from them.
 * Money is stored in paisa and shown in Tk (_bdt).
 */

export interface RideRow {
  id: number;
  vehicle_type: string;
  is_shared: boolean;
  /** R16: only women may hold a seat. */
  women_only?: boolean;
  seats_total: number;
  seats_free: number;
  status: string;
  driver_id: number | null;
  vehicle_id: number | null;
  version: number;
  cancel_reason: string | null;
  /** The driver who cancelled after accepting (S13 metric, not a strike); set only by a driver cancel. */
  cancelled_by_driver_id?: number | null;
  /** Where the search for a driver stands (S10): NONE, SEARCHING, ASSIGNED, NO_DRIVERS or CANCELLED. */
  dispatch_status?: string;
  created_at: Date;
  accepted_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  cancelled_at: Date | null;
}

export interface PassengerRow {
  id: number;
  ride_id: number;
  rider_id: number;
  join_request_id: number | null;
  seats: number;
  status: string;
  pickup_lat: string;
  pickup_lng: string;
  drop_lat: string;
  drop_lng: string;
  distance_m: number;
  locked_fare_paisa: number;
  ceiling_paisa: number;
  pricing_snapshot: Record<string, unknown>;
  pickup_pin: string;
  arrived_at: Date | null;
  picked_up_at: Date | null;
  dropped_at: Date | null;
  cancelled_at: Date | null;
  created_at: Date;
  /** The driver's straight-line pickup ETA at accept, in seconds (S13); null when unknown. */
  accepted_eta_seconds?: number | null;
  /** The cancellation fee charged for this seat, in paisa, and why none was (S13). */
  cancel_fee_paisa?: number;
  cancel_fee_waived_reason?: string | null;
  /** Read with the rider's user and ratings; missing on a seat straight from INSERT. */
  rider_first_name?: string;
  rider_rating?: number | null;
  /** How a DROPPED seat was paid; read from the ledger next to the seat. */
  payment?: SeatPayment;
}

/** Who drives a ride and in what. Read next to the ride, only for rides that have a driver. */
export interface DriverRow {
  ride_id: number;
  first_name: string;
  rating: number | null;
  reg_no: string | null;
}

export interface Point {
  lat: number;
  lng: number;
}

/** How a finished seat was paid, in Tk: cash_bdt is what the rider gives the driver by hand. */
export interface SeatPaymentView {
  cash_bdt: number;
  bkash_bdt: number;
  /** Ride credit from change an earlier driver could not give. */
  credit_used_bdt: number;
  /** Unpaid cancellation fees, collected with this fare. */
  fees_bdt: number;
}

export interface PassengerView {
  id: number;
  rider_id: number;
  status: string;
  seats: number;
  /** What co-riders see of each other (FR-SH-8). Never the phone number. */
  rider_first_name?: string;
  /** The rider's average stars, 1 decimal; null until someone rates them. */
  rider_rating?: number | null;
  join_request_id?: number | null;
  origin?: string | null;
  destination?: string | null;
  pickup?: Point;
  drop?: Point;
  distance_km?: number;
  fare_bdt?: number;
  ceiling_bdt?: number;
  /** When the driver arrived at this pickup; the no-show wait counts from here. */
  arrived_at?: Date | null;
  dropped_at?: Date | null;
  /** Only for the rider who owns the seat: they tell it to the driver at pickup. */
  pickup_pin?: string;
  /** Once dropped off, for whoever sees the fare. */
  payment?: SeatPaymentView;
}

export interface RideView {
  id: number;
  status: string;
  vehicle_type: string;
  is_shared: boolean;
  /** R16: only women may join. */
  women_only: boolean;
  seats_total: number;
  seats_free: number;
  driver_id: number | null;
  vehicle_id: number | null;
  /** How the riders find the right vehicle; null while there is no driver. Never the phone number. */
  driver_first_name: string | null;
  /** The driver's average stars, 1 decimal; null until someone rates them. */
  driver_rating: number | null;
  /** The number plate. */
  vehicle_reg_no: string | null;
  cancel_reason: string | null;
  created_at: Date;
  accepted_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  cancelled_at: Date | null;
  /** NONE (pull model), SEARCHING, ASSIGNED, NO_DRIVERS (the rider can retry) or CANCELLED. */
  dispatch_status: string;
  passengers: PassengerView[];
}

export const LIVE_SEAT_STATUSES = ['CONFIRMED', 'PICKED_UP'];
/** A ride with its driver that has not finished yet. */
export const RUNNING_RIDE_STATUSES = ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'];
/** A ride that still holds its driver's vehicle: running, or waiting for a handover. */
export const ACTIVE_RIDE_STATUSES = [...RUNNING_RIDE_STATUSES, 'AWAITING_HANDOVER'];

/** A new 4-digit pickup PIN (0000-9999), from a secure random source. */
export function newPickupPin(): string {
  return String(randomInt(0, 10000)).padStart(4, '0');
}

/** Straight-line (haversine) distance in metres. */
export function straightLineMeters(from: Point, to: Point): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(to.lat - from.lat);
  const dLng = rad(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371000 * 2 * Math.asin(Math.sqrt(a)));
}

/**
 * The trip distance in metres: the rider's route distance if given, else the straight line.
 * No road is shorter than the straight line, so a route distance below it is raised to it: the
 * rider can't book a long trip at a short trip's fare. Two stops at the same place give 0, with
 * or without a route distance, so the caller refuses them.
 */
export function tripMeters(distanceKm: number | undefined, from: Point, to: Point): number {
  const straight = straightLineMeters(from, to);
  if (distanceKm === undefined || straight === 0) {
    return straight;
  }
  return Math.max(Math.round(distanceKm * 1000), straight);
}

/** A stop from its numeric columns, which raw SQL returns as strings. */
export const point = (lat: string, lng: string): Point => ({ lat: Number(lat), lng: Number(lng) });

function toSeatPaymentView(farePaisa: number, paid: SeatPayment): SeatPaymentView {
  return {
    cash_bdt: paisaToTk(farePaisa - paid.paidByBkashPaisa - paid.creditUsedPaisa + paid.feesCollectedPaisa),
    bkash_bdt: paisaToTk(paid.paidByBkashPaisa),
    credit_used_bdt: paisaToTk(paid.creditUsedPaisa),
    fees_bdt: paisaToTk(paid.feesCollectedPaisa),
  };
}

/**
 * Everyone on the ride sees each seat's status and its rider's first name and
 * rating (FR-SH-8). The seat's own rider, the ride's driver and staff also see
 * stops and fare; only the seat's rider sees the pickup PIN. Phone numbers are
 * never shown.
 */
export function toPassengerView(
  p: PassengerRow,
  ride: Pick<RideRow, 'driver_id'>,
  viewer: AuthUser,
): PassengerView {
  const view: PassengerView = {
    id: p.id,
    rider_id: p.rider_id,
    status: p.status,
    seats: p.seats,
  };
  if (p.rider_first_name !== undefined) {
    view.rider_first_name = p.rider_first_name;
    view.rider_rating = p.rider_rating ?? null;
  }
  const isOwner = viewer.id === p.rider_id;
  if (isOwner || viewer.id === ride.driver_id || isStaff(viewer)) {
    Object.assign(view, {
      join_request_id: p.join_request_id,
      origin: (p.pricing_snapshot?.originLabel as string | undefined) ?? null,
      destination: (p.pricing_snapshot?.destinationLabel as string | undefined) ?? null,
      pickup: point(p.pickup_lat, p.pickup_lng),
      drop: point(p.drop_lat, p.drop_lng),
      distance_km: p.distance_m / 1000,
      fare_bdt: paisaToTk(p.locked_fare_paisa),
      ceiling_bdt: paisaToTk(p.ceiling_paisa),
      arrived_at: p.arrived_at,
      dropped_at: p.dropped_at,
      ...(p.payment ? { payment: toSeatPaymentView(p.locked_fare_paisa, p.payment) } : {}),
    });
  }
  if (isOwner) {
    view.pickup_pin = p.pickup_pin;
  }
  return view;
}

export function toRideView(
  ride: RideRow,
  passengers: PassengerRow[],
  viewer: AuthUser,
  drivers: DriverRow[] = [],
): RideView {
  const driver = drivers.find((d) => d.ride_id === ride.id);
  return {
    id: ride.id,
    status: ride.status,
    vehicle_type: ride.vehicle_type,
    is_shared: ride.is_shared,
    women_only: ride.women_only ?? false,
    seats_total: ride.seats_total,
    seats_free: ride.seats_free,
    driver_id: ride.driver_id,
    vehicle_id: ride.vehicle_id,
    driver_first_name: driver?.first_name ?? null,
    driver_rating: driver?.rating ?? null,
    vehicle_reg_no: driver?.reg_no ?? null,
    cancel_reason: ride.cancel_reason,
    created_at: ride.created_at,
    accepted_at: ride.accepted_at,
    started_at: ride.started_at,
    completed_at: ride.completed_at,
    cancelled_at: ride.cancelled_at,
    dispatch_status: ride.dispatch_status ?? 'NONE',
    passengers: passengers
      .filter((p) => p.ride_id === ride.id)
      .map((p) => toPassengerView(p, ride, viewer)),
  };
}
