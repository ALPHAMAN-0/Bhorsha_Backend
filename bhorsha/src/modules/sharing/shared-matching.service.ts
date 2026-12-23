import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import { inTransaction, type Tx } from '../../common/transaction.js';
import { pointToSegmentMeters, type GeoPoint } from '../flood/geometry.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { DEFAULT_ETA_SPEED_KMH } from '../trips/cancellation-policy.js';
import { straightLineMeters } from '../trips/trip-views.js';
import {
  alongRoute,
  bestInsertion,
  type Candidate,
  MATCH_RADIUS_M,
  matchInfoOf,
  nearestFirstPlan,
  OFFER_CORRIDOR_M,
  pickBest,
  type PlanStop,
  travelSeconds,
} from './matching.js';

const TICK_MS = 2_000;
/** Bookings matched per run at most (the rest wait for the next beat). */
const BATCH = 25;
/** A Share booking older than this is left to dispatch alone. */
const MATCH_WINDOW_MINUTES = 15;
const DEFAULT_REQUEST_TTL_SECONDS = 12;
/** About 2.2 km of latitude: the box the SQL prefilters with before the exact distance. */
const BOX_DEG = 0.02;

/** A waiting Share booking and its own seat. */
interface Booking {
  ride_id: number;
  vehicle_type: string;
  passenger_id: number;
  rider_id: number;
  seats: number;
  pickup_lat: string;
  pickup_lng: string;
  drop_lat: string;
  drop_lng: string;
  distance_m: number;
  locked_fare_paisa: string;
  ceiling_paisa: string;
  pricing_snapshot: Record<string, unknown>;
  /** R16: the booking is for women only. */
  women_only: boolean;
  rider_gender: string | null;
}

interface RideCandidateRow {
  id: number;
  driver_id: number;
  last_lat: string;
  last_lng: string;
  rating: number | null;
}

interface SeatRow {
  ride_id: number;
  id: number;
  status: 'CONFIRMED' | 'PICKED_UP';
  pickup_lat: string;
  pickup_lng: string;
  drop_lat: string;
  drop_lng: string;
  distance_m: number;
}

interface OfferCandidateRow {
  id: number;
  driver_id: number;
  from_lat: string;
  from_lng: string;
  to_lat: string;
  to_lng: string;
  last_lat: string | null;
  last_lng: string | null;
  rating: number | null;
}

const WAITING_BOOKINGS_SQL = `
SELECT r.id AS ride_id
  FROM rides r
 WHERE r.is_shared AND r.status = 'REQUESTED' AND r.created_at > now() - make_interval(mins => $1)
   AND NOT EXISTS (SELECT 1 FROM join_requests jr
                    JOIN ride_passengers p ON p.ride_id = r.id AND p.join_request_id IS NULL
                   WHERE jr.rider_id = p.rider_id AND jr.status = 'PENDING' AND jr.expires_at > now())
 ORDER BY r.created_at
 LIMIT $2`;

const LOCK_BOOKING_SQL = `
SELECT r.id AS ride_id, r.vehicle_type, p.id AS passenger_id, p.rider_id, p.seats,
       p.pickup_lat, p.pickup_lng, p.drop_lat, p.drop_lng, p.distance_m,
       p.locked_fare_paisa, p.ceiling_paisa, p.pricing_snapshot, r.women_only, u.gender AS rider_gender
  FROM rides r
  JOIN ride_passengers p ON p.ride_id = r.id AND p.join_request_id IS NULL AND p.status = 'CONFIRMED'
  JOIN users u ON u.id = p.rider_id
 WHERE r.id = $1 AND r.is_shared AND r.status = 'REQUESTED'
   FOR UPDATE OF r SKIP LOCKED`;

const RATING_SQL = `(SELECT round(avg(rt.stars), 2)::float8 FROM ratings rt WHERE rt.to_user_id = dp.user_id)`;
/** The driver can take a rider now: online (so their location is fresh), active and not suspended. */
const DRIVER_OK_SQL = `dp.status = 'ONLINE' AND u.is_active AND (u.suspended_until IS NULL OR u.suspended_until <= now())`;

const RIDE_CANDIDATES_SQL = `
SELECT r.id, r.driver_id, dp.last_lat, dp.last_lng, ${RATING_SQL} AS rating
  FROM rides r
  JOIN driver_profiles dp ON dp.user_id = r.driver_id
  JOIN users u ON u.id = r.driver_id
 WHERE r.is_shared AND r.status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
   AND r.vehicle_type = $1 AND r.seats_free >= $2 AND r.driver_id <> $3 AND ${DRIVER_OK_SQL}
   AND dp.last_lat BETWEEN $4::numeric - $6 AND $4::numeric + $6
   AND dp.last_lng BETWEEN $5::numeric - $6 AND $5::numeric + $6
   AND NOT EXISTS (SELECT 1 FROM join_requests jr WHERE jr.booking_ride_id = $7 AND jr.ride_id = r.id)
   -- R16: a women-only ride takes women only; a women-only booking joins a ride of women only.
   AND (NOT r.women_only OR $8::text = 'FEMALE')
   AND (NOT $9::boolean OR NOT EXISTS (
         SELECT 1 FROM ride_passengers lp JOIN users lu ON lu.id = lp.rider_id
          WHERE lp.ride_id = r.id AND lp.status IN ('CONFIRMED', 'PICKED_UP') AND lu.gender IS DISTINCT FROM 'FEMALE'))
 LIMIT 20`;

const LIVE_SEATS_SQL = `
SELECT ride_id, id, status, pickup_lat, pickup_lng, drop_lat, drop_lng, distance_m
  FROM ride_passengers
 WHERE ride_id = ANY ($1::int[]) AND status IN ('CONFIRMED', 'PICKED_UP')
 ORDER BY ride_id, id`;

const OFFER_CANDIDATES_SQL = `
SELECT o.id, o.driver_id, o.from_lat, o.from_lng, o.to_lat, o.to_lng, dp.last_lat, dp.last_lng,
       ${RATING_SQL} AS rating
  FROM route_offers o
  JOIN driver_profiles dp ON dp.user_id = o.driver_id
  JOIN users u ON u.id = o.driver_id
 WHERE o.status = 'OPEN' AND o.expires_at > now() AND o.ride_id IS NULL
   AND o.vehicle_type = $1 AND o.seats_offered >= $2 AND o.driver_id <> $3 AND ${DRIVER_OK_SQL}
   AND NOT EXISTS (SELECT 1 FROM join_requests jr WHERE jr.booking_ride_id = $4 AND jr.route_offer_id = o.id)
 LIMIT 50`;

const INSERT_MATCH_SQL = `
INSERT INTO join_requests (ride_id, route_offer_id, rider_id, driver_id, initiated_by, seats,
                           pickup_lat, pickup_lng, drop_lat, drop_lng, distance_m,
                           quoted_fare_paisa, ceiling_paisa, pricing_snapshot, expires_at,
                           booking_ride_id, match_info)
VALUES ($1, $2, $3, $4, 'RIDER', $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb,
        now() + make_interval(secs => $14), $15, $16::jsonb)
RETURNING id`;

const point = (lat: string | number, lng: string | number): GeoPoint => ({ lat: Number(lat), lng: Number(lng) });

/**
 * R10 (FR-SH-2, README §12 "Matching"): a Share booking first tries to join a ride already under
 * way. A job looks at waiting Share bookings every 2 s; for each it scores running shared rides
 * (driver within 2 km) and open route offers (passing within 500 m of the pickup and the drop-off),
 * and sends the best one's driver a join request with the booked fare. The driver has 12 s (FR-SH-5);
 * if they accept, the seat transaction moves the rider and cancels the booking. Meanwhile dispatch
 * keeps looking for a new driver, so when nothing fits, or the driver says no, the booking is
 * served as a new shared ride (step 5). A driver is asked at most once per booking.
 */
@Injectable()
export class SharedMatchingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('SharedMatching');
  private readonly job = new IntervalJob('SharedMatching', TICK_MS, () => this.tick());
  readonly enabled: boolean;
  private readonly speedKmh: number;
  private readonly requestTtlSeconds: number;

  constructor(
    private readonly dataSource: DataSource,
    private readonly realtime: RealtimeService,
    config: ConfigService,
  ) {
    this.enabled = config.get<string>('SHARED_MATCHING_ENABLED', 'true') !== 'false';
    const speed = Number(config.get('PICKUP_ETA_SPEED_KMH', DEFAULT_ETA_SPEED_KMH));
    this.speedKmh = Number.isFinite(speed) && speed > 0 ? speed : DEFAULT_ETA_SPEED_KMH;
    const ttl = Number(config.get('RIDER_REQUEST_TTL_SECONDS', DEFAULT_REQUEST_TTL_SECONDS));
    this.requestTtlSeconds = Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_REQUEST_TTL_SECONDS;
  }

  onModuleInit(): void {
    if (this.enabled) {
      this.job.start();
    }
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  /** One run: tries every waiting Share booking once. Returns how many got a join request. */
  async tick(): Promise<number> {
    const waiting: Array<{ ride_id: number }> = await this.dataSource.query(WAITING_BOOKINGS_SQL, [
      MATCH_WINDOW_MINUTES,
      BATCH,
    ]);
    let made = 0;
    for (const { ride_id } of waiting) {
      try {
        made += (await this.matchBooking(ride_id)) ? 1 : 0;
      } catch (error) {
        this.logger.warn(`Booking ${ride_id}: ${(error as Error).message}`);
      }
    }
    return made;
  }

  /** Matches one booking now. Returns the join request's id, or null when nothing fits. */
  async matchBooking(bookingRideId: number): Promise<number | null> {
    const made = await inTransaction(this.dataSource, async (tx) => {
      const booking = await tx.one<Booking>(LOCK_BOOKING_SQL, [bookingRideId]);
      if (!booking) {
        return null; // taken by dispatch, cancelled, or another instance is on it
      }
      const pending = await tx.one(
        `SELECT id FROM join_requests WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now()`,
        [booking.rider_id],
      );
      if (pending) {
        return null;
      }
      const best = pickBest([...(await this.rideCandidates(tx, booking)), ...(await this.offerCandidates(tx, booking))]);
      if (!best) {
        return null;
      }
      const row = await tx.one<{ id: number }>(INSERT_MATCH_SQL, [
        best.kind === 'RIDE' ? best.id : null,
        best.kind === 'ROUTE_OFFER' ? best.id : null,
        booking.rider_id,
        best.driverId,
        booking.seats,
        booking.pickup_lat,
        booking.pickup_lng,
        booking.drop_lat,
        booking.drop_lng,
        booking.distance_m,
        booking.locked_fare_paisa,
        booking.ceiling_paisa,
        JSON.stringify(booking.pricing_snapshot),
        this.requestTtlSeconds,
        booking.ride_id,
        JSON.stringify(matchInfoOf(best)),
      ]);
      return {
        requestId: row!.id,
        rideId: best.kind === 'RIDE' ? best.id : null,
        riderId: booking.rider_id,
        driverId: best.driverId,
      };
    });
    if (!made) {
      return null;
    }
    this.realtime.joinRequestChanged(made.requestId, made.riderId, made.driverId);
    // Hints for the apps: the driver's ride (or none yet, for a route offer) and the rider's booking.
    if (made.rideId !== null) {
      void this.realtime.rideChanged(made.rideId);
    }
    void this.realtime.rideChanged(bookingRideId);
    return made.requestId;
  }

  private async rideCandidates(tx: Tx, booking: Booking): Promise<Candidate[]> {
    const pickup = point(booking.pickup_lat, booking.pickup_lng);
    const rides = (
      await tx.rows<RideCandidateRow>(RIDE_CANDIDATES_SQL, [
        booking.vehicle_type,
        booking.seats,
        booking.rider_id,
        pickup.lat,
        pickup.lng,
        BOX_DEG,
        booking.ride_id,
        booking.rider_gender,
        booking.women_only ?? false,
      ])
    ).filter((r) => straightLineMeters(point(r.last_lat, r.last_lng), pickup) <= MATCH_RADIUS_M);
    if (rides.length === 0) {
      return [];
    }
    const seats = await tx.rows<SeatRow>(LIVE_SEATS_SQL, [rides.map((r) => r.id)]);
    return rides.flatMap((ride) => {
      const mine = seats.filter((s) => s.ride_id === ride.id);
      const stops: PlanStop[] = mine.flatMap((s): PlanStop[] => [
        ...(s.status === 'CONFIRMED' ? [{ kind: 'PICKUP' as const, passenger: s.id, at: point(s.pickup_lat, s.pickup_lng) }] : []),
        { kind: 'DROP', passenger: s.id, at: point(s.drop_lat, s.drop_lng) },
      ]);
      const start = point(ride.last_lat, ride.last_lng);
      const solo = new Map(mine.map((s) => [s.id, this.soloSeconds(s)]));
      const insertion = bestInsertion(start, nearestFirstPlan(start, stops), solo, this.request(booking), this.speedKmh);
      return insertion
        ? [{ kind: 'RIDE' as const, id: ride.id, driverId: ride.driver_id, rating: ride.rating, insertion, coRiders: mine.length }]
        : [];
    });
  }

  private async offerCandidates(tx: Tx, booking: Booking): Promise<Candidate[]> {
    const pickup = point(booking.pickup_lat, booking.pickup_lng);
    const drop = point(booking.drop_lat, booking.drop_lng);
    const offers = await tx.rows<OfferCandidateRow>(OFFER_CANDIDATES_SQL, [
      booking.vehicle_type,
      booking.seats,
      booking.rider_id,
      booking.ride_id,
    ]);
    return offers.flatMap((offer) => {
      const from = point(offer.from_lat, offer.from_lng);
      const to = point(offer.to_lat, offer.to_lng);
      const onTheWay =
        pointToSegmentMeters(pickup, from, to) <= OFFER_CORRIDOR_M &&
        pointToSegmentMeters(drop, from, to) <= OFFER_CORRIDOR_M &&
        alongRoute(pickup, from, to) < alongRoute(drop, from, to);
      if (!onTheWay) {
        return [];
      }
      const start = offer.last_lat !== null && offer.last_lng !== null ? point(offer.last_lat, offer.last_lng) : from;
      const plan: PlanStop[] = [{ kind: 'END', passenger: -1, at: to }];
      const insertion = bestInsertion(start, plan, new Map(), this.request(booking), this.speedKmh);
      return insertion
        ? [{ kind: 'ROUTE_OFFER' as const, id: offer.id, driverId: offer.driver_id, rating: offer.rating, insertion, coRiders: 0 }]
        : [];
    });
  }

  private request(booking: Booking) {
    return {
      pickup: point(booking.pickup_lat, booking.pickup_lng),
      drop: point(booking.drop_lat, booking.drop_lng),
      soloSeconds: this.soloSeconds(booking),
    };
  }

  /** A seat's solo trip time: its trip distance at the matching speed (at least the straight line). */
  private soloSeconds(seat: Pick<SeatRow, 'pickup_lat' | 'pickup_lng' | 'drop_lat' | 'drop_lng' | 'distance_m'>): number {
    const straight = travelSeconds(point(seat.pickup_lat, seat.pickup_lng), point(seat.drop_lat, seat.drop_lng), this.speedKmh);
    return Math.max(straight, Math.ceil(seat.distance_m / ((this.speedKmh * 1000) / 3600)));
  }
}
