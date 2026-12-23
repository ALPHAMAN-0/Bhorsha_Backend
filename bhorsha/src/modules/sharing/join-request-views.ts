import { paisaToTk } from '../../common/money.js';
import { type Point, point } from '../trips/trip-views.js';
import type { MatchInfo } from './matching.js';

/**
 * A join_requests row as raw SQL returns it (numeric stops come back as
 * strings), and the API view built from it. Money is stored in paisa and shown
 * in Tk (_bdt).
 */

export interface JoinRequestRow {
  id: number;
  ride_id: number | null;
  route_offer_id: number | null;
  rider_id: number;
  driver_id: number;
  initiated_by: string;
  seats: number;
  pickup_lat: string;
  pickup_lng: string;
  drop_lat: string;
  drop_lng: string;
  distance_m: number;
  quoted_fare_paisa: number;
  ceiling_paisa: number;
  pricing_snapshot: Record<string, unknown>;
  status: string;
  expires_at: Date;
  decided_at: Date | null;
  created_at: Date;
  /** Set when the matcher made the request (R10). */
  booking_ride_id?: number | null;
  match_info?: MatchInfo | null;
}

/** What the two sides may know of each other before they answer (FR-SH-8). */
export interface PersonRow {
  id: number;
  first_name: string;
  rating: number | null;
}

/** What both sides see of a match (README §12 "Consent"): minutes, rounded up. */
export interface MatchView {
  added_minutes: number;
  pickup_eta_minutes: number;
  arrival_eta_minutes: number;
  co_riders: number;
  extra_stops: number;
}

export interface JoinRequestView {
  id: number;
  ride_id: number | null;
  route_offer_id: number | null;
  rider_id: number;
  driver_id: number;
  /** In GET /join-requests/my: who asks and who drives, with their average stars. Never a phone number. */
  rider_first_name?: string;
  rider_rating?: number | null;
  driver_first_name?: string;
  driver_rating?: number | null;
  initiated_by: string;
  seats: number;
  pickup: Point;
  drop: Point;
  distance_km: number;
  quoted_fare_bdt: number;
  ceiling_bdt: number;
  status: string;
  expires_at: Date;
  decided_at: Date | null;
  created_at: Date;
  /** Only on a request the matcher made: the booking it came from and what the match costs. */
  booking_ride_id?: number;
  match?: MatchView;
}

const minutes = (seconds: number) => Math.ceil(seconds / 60);

/** A PENDING request past its expires_at is shown as EXPIRED (expiry is computed on read). */
export function toJoinRequestView(
  row: JoinRequestRow,
  now: Date = new Date(),
  people?: Map<number, PersonRow>,
): JoinRequestView {
  const expired = row.status === 'PENDING' && new Date(row.expires_at) <= now;
  const rider = people?.get(row.rider_id);
  const driver = people?.get(row.driver_id);
  return {
    id: row.id,
    ride_id: row.ride_id,
    route_offer_id: row.route_offer_id,
    rider_id: row.rider_id,
    driver_id: row.driver_id,
    ...(rider ? { rider_first_name: rider.first_name, rider_rating: rider.rating } : {}),
    ...(driver ? { driver_first_name: driver.first_name, driver_rating: driver.rating } : {}),
    initiated_by: row.initiated_by,
    seats: row.seats,
    pickup: point(row.pickup_lat, row.pickup_lng),
    drop: point(row.drop_lat, row.drop_lng),
    distance_km: row.distance_m / 1000,
    quoted_fare_bdt: paisaToTk(row.quoted_fare_paisa),
    ceiling_bdt: paisaToTk(row.ceiling_paisa),
    status: expired ? 'EXPIRED' : row.status,
    expires_at: row.expires_at,
    decided_at: row.decided_at,
    created_at: row.created_at,
    ...(row.match_info && row.booking_ride_id
      ? {
          booking_ride_id: row.booking_ride_id,
          match: {
            added_minutes: minutes(row.match_info.addedSeconds),
            pickup_eta_minutes: minutes(row.match_info.pickupEtaSeconds),
            arrival_eta_minutes: minutes(row.match_info.arrivalEtaSeconds),
            co_riders: row.match_info.coRiders,
            extra_stops: 2,
          },
        }
      : {}),
  };
}
