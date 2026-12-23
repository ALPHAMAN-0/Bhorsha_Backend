import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { assertNotSuspended } from '../../common/suspension.js';
import { inTransaction, type Tx } from '../../common/transaction.js';
import { VehicleType } from '../fleet/vehicle-type.js';
import { Role } from '../identity/entities/user.entity.js';
import { FloodRouteCheck } from '../flood/flood-route-check.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { RidesService } from '../trips/rides.service.js';
import { WomenOnlyService } from '../trips/women-only.service.js';
import {
  type PassengerView,
  type RideRow,
  RUNNING_RIDE_STATUSES,
  straightLineMeters,
  toPassengerView,
  tripMeters,
} from '../trips/trip-views.js';
import { CreateJoinRequestDto } from './dto/create-join-request.dto.js';
import {
  type JoinRequestRow,
  type JoinRequestView,
  type PersonRow,
  toJoinRequestView,
} from './join-request-views.js';

/** Rider join requests live 12 s by default (doc/databaseSQL.md section 9); raise it in .env for Swagger demos. */
const DEFAULT_REQUEST_TTL_SECONDS = 12;
const MAX_NEARBY_RESULTS = 20;

/** A pending request's route and the vehicle type of the ride (or route offer) it asks to join. */
const ROUTE_OF_PENDING_REQUEST_SQL = `
SELECT COALESCE(r.vehicle_type, o.vehicle_type) AS "vehicleType",
       jr.pickup_lat AS "pickupLat", jr.pickup_lng AS "pickupLng",
       jr.drop_lat AS "dropLat", jr.drop_lng AS "dropLng"
  FROM join_requests jr
  LEFT JOIN rides r ON r.id = jr.ride_id
  LEFT JOIN route_offers o ON o.id = jr.route_offer_id
 WHERE jr.id = $1 AND jr.status = 'PENDING'`;

const PEOPLE_SQL = `
SELECT u.id, split_part(btrim(u.full_name), ' ', 1) AS first_name,
       (SELECT round(avg(rt.stars), 1)::float8 FROM ratings rt WHERE rt.to_user_id = u.id) AS rating
  FROM users u
 WHERE u.id = ANY($1::int[])`;

const NEARBY_SQL = `
SELECT 'RIDE' AS kind, r.id AS ride_id, NULL::int AS route_offer_id, r.driver_id,
       r.vehicle_type, r.seats_free AS seats_available, r.status::text AS status,
       dp.last_lat AS lat, dp.last_lng AS lng, NULL::timestamptz AS expires_at, r.women_only
  FROM rides r
  JOIN driver_profiles dp ON dp.user_id = r.driver_id
 WHERE r.is_shared AND r.status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')
   AND r.seats_free > 0 AND dp.last_lat IS NOT NULL
   AND (NOT r.women_only OR $1::boolean) -- R16: women-only rides are listed to women only
UNION ALL
SELECT 'ROUTE_OFFER', NULL, o.id, o.driver_id,
       o.vehicle_type, o.seats_offered, o.status::text,
       o.from_lat, o.from_lng, o.expires_at, false
  FROM route_offers o
 WHERE o.status = 'OPEN' AND o.expires_at > now() AND o.ride_id IS NULL`;

interface NearbyRow {
  kind: 'RIDE' | 'ROUTE_OFFER';
  ride_id: number | null;
  route_offer_id: number | null;
  driver_id: number;
  vehicle_type: string;
  seats_available: number;
  status: string;
  lat: string;
  lng: string;
  expires_at: Date | null;
  women_only: boolean;
}

interface RouteOfferRow {
  id: number;
  driver_id: number;
  ride_id: number | null;
  vehicle_id: number;
  vehicle_type: string;
  seats_offered: number;
  status: string;
  expired: boolean;
}

/**
 * The rider's side of sharing: find a shared ride or route offer nearby, ask to
 * join it, and answer a request or an invite. Accepting runs the seat
 * transaction: this module writes route_offers and join_requests, and trips
 * writes rides and ride_passengers through RidesService, in the same transaction.
 */
@Injectable()
export class JoinRequestsService {
  private readonly requestTtlSeconds: number;

  constructor(
    private readonly ridesService: RidesService,
    private readonly pricingService: PricingService,
    private readonly dataSource: DataSource,
    config: ConfigService,
    private readonly floodCheck: FloodRouteCheck,
    private readonly realtime: RealtimeService,
    private readonly womenOnly: WomenOnlyService,
  ) {
    const ttl = Number(config.get('RIDER_REQUEST_TTL_SECONDS', DEFAULT_REQUEST_TTL_SECONDS));
    this.requestTtlSeconds = Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_REQUEST_TTL_SECONDS;
  }

  /**
   * Running shared rides with a free seat (located at their driver) and open
   * "going this way" route offers, nearest first, within radiusKm.
   */
  async getNearbyOffers(lat = 23.8103, lng = 90.4125, radiusKm = 5.0, viewerId?: number) {
    if (![lat, lng, radiusKm].every(Number.isFinite) || radiusKm <= 0) {
      throw new BadRequestException('lat, lng and radius_km must be numbers (radius above 0)');
    }
    const woman = viewerId !== undefined && (await this.womenOnly.genderOf(viewerId)) === 'FEMALE';
    const rows: NearbyRow[] = await this.dataSource.query(NEARBY_SQL, [woman]);
    const here = { lat, lng };
    const nearest = rows
      .map((row) => ({
        kind: row.kind,
        ride_id: row.ride_id,
        route_offer_id: row.route_offer_id,
        driver_id: row.driver_id,
        vehicle_type: row.vehicle_type,
        seats_available: row.seats_available,
        status: row.status,
        women_only: row.women_only,
        distance_km:
          Math.round(straightLineMeters(here, { lat: Number(row.lat), lng: Number(row.lng) }) / 10) /
          100,
        expires_at: row.expires_at,
      }))
      .filter((item) => item.distance_km <= radiusKm)
      .sort((a, b) => a.distance_km - b.distance_km)
      .slice(0, MAX_NEARBY_RESULTS);
    const drivers = await this.peopleById(nearest.map((item) => item.driver_id));
    return nearest.map((item) => ({
      ...item,
      driver_first_name: drivers.get(item.driver_id)?.first_name,
      driver_rating: drivers.get(item.driver_id)?.rating ?? null,
    }));
  }

  private async peopleById(ids: number[]): Promise<Map<number, PersonRow>> {
    if (ids.length === 0) {
      return new Map();
    }
    const people: PersonRow[] = await this.dataSource.query(PEOPLE_SQL, [[...new Set(ids)]]);
    return new Map(people.map((person) => [person.id, person]));
  }

  /**
   * A rider asks to join a driver's running shared ride or open route offer.
   * The fare is quoted now (shared price, locked if accepted); the request
   * expires after RIDER_REQUEST_TTL_SECONDS.
   */
  async createJoinRequest(user: AuthUser, dto: CreateJoinRequestDto): Promise<JoinRequestView> {
    if (user.role !== Role.RIDER) {
      throw new ForbiddenException('Only riders can ask to join a ride');
    }
    assertNotSuspended(user);
    if ((dto.ride_id === undefined) === (dto.route_offer_id === undefined)) {
      throw new BadRequestException('Send exactly one of ride_id or route_offer_id');
    }
    const seats = dto.seats ?? 1;
    const pickup = { lat: dto.pickup_lat, lng: dto.pickup_lng };
    const drop = { lat: dto.dropoff_lat, lng: dto.dropoff_lng };
    const distanceM = tripMeters(dto.distance_km, pickup, drop);
    if (distanceM <= 0) {
      throw new BadRequestException('Pickup and drop-off are the same place');
    }

    const target = dto.ride_id !== undefined
      ? await this.joinableRide(dto.ride_id)
      : await this.joinableOffer(dto.route_offer_id!);
    if (target.seatsFree < seats) {
      throw new ConflictException(`Seats left: ${target.seatsFree}`);
    }
    if (target.driverId === user.id) {
      throw new BadRequestException('You cannot join your own ride');
    }
    if (target.womenOnly) {
      await this.womenOnly.assertMayJoin(user.id); // R16: 403 unless a woman (the seat trigger backs it)
    }

    const liveSeat = await this.ridesService.findLiveSeat(user.id);
    if (liveSeat && !(liveSeat.rideStatus === 'REQUESTED' && liveSeat.joinRequestId === null)) {
      throw new ConflictException(`You already have an active ride (ride ${liveSeat.rideId})`);
    }
    // R10: what the rider asks for themselves replaces what the matcher asked on their behalf.
    await this.dataSource.query(
      `UPDATE join_requests SET status = 'EXPIRED'
        WHERE rider_id = $1 AND status = 'PENDING' AND booking_ride_id IS NOT NULL`,
      [user.id],
    );
    const [open] = await this.dataSource.query(
      `SELECT id FROM join_requests
        WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now()
          AND ride_id IS NOT DISTINCT FROM $2 AND route_offer_id IS NOT DISTINCT FROM $3`,
      [user.id, dto.ride_id ?? null, dto.route_offer_id ?? null],
    );
    if (open) {
      throw new ConflictException(`You already asked to join this (request ${open.id})`);
    }

    await this.floodCheck.assertOffered(target.vehicleType as VehicleType, pickup, drop); // S12
    const price = await this.pricingService.priceTrip(
      target.vehicleType as VehicleType,
      distanceM,
      true,
      { pickup },
    );
    const [row]: JoinRequestRow[] = await this.dataSource.query(
      `INSERT INTO join_requests (ride_id, route_offer_id, rider_id, driver_id, initiated_by, seats,
                                  pickup_lat, pickup_lng, drop_lat, drop_lng, distance_m,
                                  quoted_fare_paisa, ceiling_paisa, pricing_snapshot, expires_at)
       VALUES ($1, $2, $3, $4, 'RIDER', $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb,
               now() + make_interval(secs => $14))
       RETURNING *`,
      [
        dto.ride_id ?? null,
        dto.route_offer_id ?? null,
        user.id,
        target.driverId,
        seats,
        pickup.lat,
        pickup.lng,
        drop.lat,
        drop.lng,
        distanceM,
        price.farePaisa,
        price.ceilingPaisa,
        JSON.stringify(price.snapshot),
        this.requestTtlSeconds,
      ],
    );
    this.realtime.joinRequestChanged(row.id, row.rider_id, row.driver_id);
    return toJoinRequestView(row);
  }

  /** Requests the user sent or received (as the rider or the driver), newest first. */
  async findMyJoinRequests(user: AuthUser): Promise<JoinRequestView[]> {
    const rows: JoinRequestRow[] = await this.dataSource.query(
      `SELECT * FROM join_requests WHERE rider_id = $1 OR driver_id = $1 ORDER BY id DESC LIMIT 50`,
      [user.id],
    );
    const people = await this.peopleById(rows.flatMap((row) => [row.rider_id, row.driver_id]));
    const now = new Date();
    return rows.map((row) => toJoinRequestView(row, now, people));
  }

  /**
   * The other side answers a join request: the driver answers a rider's
   * request, the rider answers a driver's invite. Accepting runs the seat
   * transaction from doc/databaseSQL.md section 9.
   */
  async respondJoinRequest(
    requestId: number,
    user: AuthUser,
    accept: boolean,
  ): Promise<JoinRequestView & { seat?: PassengerView }> {
    if (accept) {
      await this.assertRouteStillOffered(requestId);
    }
    const outcome = await inTransaction(this.dataSource, async (tx) => {
      const request = await tx.one<JoinRequestRow & { expired: boolean }>(
        'SELECT *, expires_at <= now() AS expired FROM join_requests WHERE id = $1',
        [requestId],
      );
      if (!request) {
        throw new NotFoundException(`Join request ${requestId} not found`);
      }
      const answererId = request.initiated_by === 'RIDER' ? request.driver_id : request.rider_id;
      if (user.id !== answererId) {
        throw new ForbiddenException(
          request.initiated_by === 'RIDER'
            ? 'Only the driver can answer this request'
            : 'Only the invited rider can answer this invite',
        );
      }
      if (request.status !== 'PENDING') {
        throw new ConflictException(`This request was already ${request.status.toLowerCase()}`);
      }
      if (request.expired) {
        throw new ConflictException('This request has expired');
      }

      if (!accept) {
        const declined = await this.closeRequest(tx, requestId, 'DECLINED');
        return { view: toJoinRequestView(declined) as JoinRequestView & { seat?: PassengerView }, rideId: null };
      }

      // 0. Both sides must be in good standing now (a suspension may have started since the request).
      await this.assertPartiesNotSuspended(tx, request, user.id);

      // 1. A route offer is locked first; heading home with no ride yet starts one now.
      const targetRideId = request.route_offer_id !== null
        ? await this.rideForOffer(tx, request.route_offer_id)
        : request.ride_id!;

      // 2. Lock the target ride and, if the rider is waiting on their own booking, that ride too.
      const liveSeat = await this.ridesService.findLiveSeat(request.rider_id, tx);
      const waiting = liveSeat?.rideStatus === 'REQUESTED' && liveSeat.joinRequestId === null;
      if (liveSeat && !waiting) {
        throw new ConflictException('This rider already has an active ride');
      }
      // R10: a matcher's request moves the rider off the booking it was made for, and only that one:
      // a rider who cancelled it, or was found a driver meanwhile, is not seated.
      if (request.booking_ride_id && (!waiting || liveSeat.rideId !== request.booking_ride_id)) {
        throw new ConflictException("The rider's booking is no longer waiting: seat no longer available");
      }
      const lockIds = waiting ? [targetRideId, liveSeat.rideId] : [targetRideId];
      const locked = await this.ridesService.lockRides(tx, lockIds);
      const target = locked.find((r) => r.id === targetRideId);

      // 3. The target must be a running shared ride with room.
      if (
        !target ||
        !target.is_shared ||
        !RUNNING_RIDE_STATUSES.includes(target.status) ||
        target.seats_free < request.seats
      ) {
        throw new ConflictException('Seat no longer available');
      }

      // R16: a women-only booking makes the ride it joins women-only. trg_rides_women_only refuses
      // if a rider on it is not a woman; trg_ride_passengers_women_only refuses step 5 for anyone
      // but a woman on a women-only ride.
      const booking = waiting ? locked.find((r) => r.id === liveSeat.rideId) : undefined;
      if (booking?.women_only && !target.women_only) {
        await tx.rows('UPDATE rides SET women_only = true WHERE id = $1', [targetRideId]);
      }

      // 4. Cancel the rider's waiting booking: their seat first, then their ride.
      if (waiting) {
        await this.ridesService.releaseWaitingBooking(tx, request.rider_id, 'JOINED_ANOTHER_RIDE', false);
      }

      // 5. The proposal becomes a seat with the quoted fare locked in.
      const seat = await this.ridesService.insertSeat(tx, {
        rideId: targetRideId,
        riderId: request.rider_id,
        joinRequestId: request.id,
        seats: request.seats,
        pickupLat: request.pickup_lat,
        pickupLng: request.pickup_lng,
        dropLat: request.drop_lat,
        dropLng: request.drop_lng,
        distanceM: request.distance_m,
        farePaisa: request.quoted_fare_paisa,
        ceilingPaisa: request.ceiling_paisa,
        // The commission rate was locked with the quote, like the fare (S3): it does not move on accept.
        pricingSnapshot: { ...request.pricing_snapshot, commissionBps: (request.pricing_snapshot?.commissionBps as number | undefined) ?? this.pricingService.commissionBps },
      });

      // 6. Take the seats (ck_rides_seats_free backstops a race).
      await this.ridesService.takeSeats(tx, targetRideId, request.seats);

      // 7. Mark the request accepted; 0 rows means it was answered or expired meanwhile.
      const accepted = await this.closeRequest(tx, requestId, 'ACCEPTED');
      return {
        view: { ...toJoinRequestView(accepted), seat: toPassengerView(seat, target, user) },
        rideId: targetRideId as number | null,
      };
    });
    this.realtime.joinRequestChanged(requestId, outcome.view.rider_id, outcome.view.driver_id);
    if (outcome.rideId !== null) {
      void this.realtime.rideChanged(outcome.rideId);
    }
    return outcome.view;
  }

  /**
   * A zone rule may have been created since the request was made: check the route again before
   * the seat is taken (S12). Runs before the transaction, so the flood check never needs a second
   * pool connection while the transaction holds one. A missing or answered request is left to the
   * transaction, which gives the proper error.
   */
  private async assertRouteStillOffered(requestId: number): Promise<void> {
    const [row]: {
      vehicleType: string;
      pickupLat: string;
      pickupLng: string;
      dropLat: string;
      dropLng: string;
    }[] = await this.dataSource.query(ROUTE_OF_PENDING_REQUEST_SQL, [requestId]);
    if (!row) {
      return;
    }
    await this.floodCheck.assertOffered(
      row.vehicleType as VehicleType,
      { lat: Number(row.pickupLat), lng: Number(row.pickupLng) },
      { lat: Number(row.dropLat), lng: Number(row.dropLng) },
    );
  }

  /** Locks the rider's and the driver's user rows (in id order) and refuses a suspended one. */
  private async assertPartiesNotSuspended(tx: Tx, request: JoinRequestRow, answererId: number): Promise<void> {
    const ids = [...new Set([request.rider_id, request.driver_id])].sort((a, b) => a - b);
    const users = await tx.rows<{ id: number; suspended_until: Date | null }>(
      'SELECT id, suspended_until FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR SHARE',
      [ids],
    );
    for (const row of users) {
      const who = row.id === answererId
        ? 'Your account'
        : row.id === request.rider_id ? "The rider's account" : "The driver's account";
      assertNotSuspended({ suspendedUntil: row.suspended_until }, who);
    }
  }

  // ---------------------------------------------------------------- helpers

  /** Locks the offer; returns its ride, starting one (ACCEPTED, shared) when the driver has none yet. */
  private async rideForOffer(tx: Tx, offerId: number): Promise<number> {
    const offer = await tx.one<RouteOfferRow>(
      'SELECT *, expires_at <= now() AS expired FROM route_offers WHERE id = $1 FOR UPDATE',
      [offerId],
    );
    if (!offer || offer.status !== 'OPEN' || offer.expired) {
      throw new ConflictException('This route offer is closed');
    }
    if (offer.ride_id !== null) {
      return offer.ride_id;
    }
    const rideId = await this.ridesService.startOfferRide(tx, {
      vehicleType: offer.vehicle_type,
      seats: offer.seats_offered,
      driverId: offer.driver_id,
      vehicleId: offer.vehicle_id,
    });
    await tx.rows('UPDATE route_offers SET ride_id = $2 WHERE id = $1', [offerId, rideId]);
    return rideId;
  }

  private async closeRequest(
    tx: Tx,
    requestId: number,
    status: 'ACCEPTED' | 'DECLINED',
  ): Promise<JoinRequestRow> {
    const row = await tx.one<JoinRequestRow>(
      `UPDATE join_requests SET status = $2, decided_at = now()
        WHERE id = $1 AND status = 'PENDING' AND expires_at > now()
       RETURNING *`,
      [requestId, status],
    );
    if (!row) {
      throw new ConflictException('This request was already answered or has expired');
    }
    return row;
  }

  private async joinableRide(rideId: number) {
    const [ride]: RideRow[] = await this.dataSource.query('SELECT * FROM rides WHERE id = $1', [
      rideId,
    ]);
    if (!ride) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    if (!ride.is_shared || !RUNNING_RIDE_STATUSES.includes(ride.status) || ride.driver_id === null) {
      throw new ConflictException("This ride is not a driver's running shared ride");
    }
    return {
      driverId: ride.driver_id,
      vehicleType: ride.vehicle_type,
      seatsFree: ride.seats_free,
      womenOnly: ride.women_only ?? false,
    };
  }

  private async joinableOffer(offerId: number) {
    const [offer]: (RouteOfferRow & { ride_seats_free: number | null; ride_status: string | null; ride_women_only: boolean })[] =
      await this.dataSource.query(
        `SELECT o.*, o.expires_at <= now() AS expired, r.seats_free AS ride_seats_free,
                r.status AS ride_status, coalesce(r.women_only, false) AS ride_women_only
           FROM route_offers o LEFT JOIN rides r ON r.id = o.ride_id
          WHERE o.id = $1`,
        [offerId],
      );
    if (!offer) {
      throw new NotFoundException(`Route offer ${offerId} not found`);
    }
    // An offer whose ride has ended (completed or cancelled) stays OPEN until it expires, but
    // no request for it could ever be accepted (the seat step needs a running ride).
    const rideEnded = offer.ride_status !== null && !RUNNING_RIDE_STATUSES.includes(offer.ride_status);
    if (offer.status !== 'OPEN' || offer.expired || rideEnded) {
      throw new ConflictException('This route offer is closed');
    }
    return {
      driverId: offer.driver_id,
      vehicleType: offer.vehicle_type,
      seatsFree: offer.ride_seats_free ?? offer.seats_offered,
      womenOnly: offer.ride_women_only,
    };
  }
}
