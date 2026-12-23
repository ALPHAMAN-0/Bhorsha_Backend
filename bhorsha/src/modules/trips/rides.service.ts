import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Page } from '../../common/dto/page.js';
import { type AuthUser, isStaff } from '../../common/guards/auth-user.js';
import { assertNotSuspended } from '../../common/suspension.js';
import { inTransaction, type Tx } from '../../common/transaction.js';
import { SEAT_CAPACITY, VehicleType } from '../fleet/vehicle-type.js';
import { Role } from '../identity/entities/user.entity.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PaymentPurpose } from '../ledger/entities/payment-intent.entity.js';
import type { PaymentView } from '../ledger/payment-views.js';
import { PaymentsService } from '../ledger/payments.service.js';
import { FloodRouteCheck } from '../flood/flood-route-check.service.js';
import { DispatchService, type Withdrawn } from '../dispatch/dispatch.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { CancellationFeeService } from './cancellation-fee.service.js';
import { CreateRideDto } from './dto/create-ride.dto.js';
import {
  type CancellationView,
  driverCancelledView,
  toCancellationView,
} from './dto/cancellation-view.dto.js';
import { RideStatus } from './entities/ride.entity.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { SeatRefundService } from './seat-refund.service.js';
import {
  type DriverRow,
  type PassengerRow,
  type RideRow,
  type RideView,
  LIVE_SEAT_STATUSES,
  newPickupPin,
  toRideView,
  tripMeters,
} from './trip-views.js';
import { WomenOnlyService } from './women-only.service.js';

const INSERT_RIDE_SQL = `
INSERT INTO rides (vehicle_type, is_shared, seats_total, seats_free, women_only)
VALUES ($1, $2, $3, $4, $5)
RETURNING *`;

const INSERT_PASSENGER_SQL = `
INSERT INTO ride_passengers (ride_id, rider_id, join_request_id, seats,
                             pickup_lat, pickup_lng, drop_lat, drop_lng, distance_m,
                             locked_fare_paisa, ceiling_paisa, pricing_snapshot, pickup_pin)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
RETURNING *`;

/**
 * A ride's seats with what co-riders may see of each rider (FR-SH-8): the first
 * name and the average stars they were given. Never the phone number.
 */
const PASSENGERS_SQL = `
SELECT p.*,
       split_part(btrim(u.full_name), ' ', 1) AS rider_first_name,
       (SELECT round(avg(rt.stars), 1)::float8
          FROM ratings rt
         WHERE rt.to_user_id = p.rider_id) AS rider_rating
  FROM ride_passengers p
  JOIN users u ON u.id = p.rider_id
 WHERE p.ride_id = ANY($1)
 ORDER BY p.id`;

/** Who drives each ride and in what, for its riders (they look for the plate). Never the phone number. */
const DRIVERS_SQL = `
SELECT r.id AS ride_id,
       split_part(btrim(u.full_name), ' ', 1) AS first_name,
       (SELECT round(avg(rt.stars), 1)::float8
          FROM ratings rt
         WHERE rt.to_user_id = r.driver_id) AS rating,
       v.reg_no
  FROM rides r
  JOIN users u ON u.id = r.driver_id
  LEFT JOIN vehicles v ON v.id = r.vehicle_id
 WHERE r.id = ANY($1)`;

/** The rider's one live seat, if any (uq_ride_passengers_one_live_seat_per_rider). */
const FIND_LIVE_SEAT_SQL = `
SELECT p.id, p.ride_id AS "rideId", p.join_request_id AS "joinRequestId", r.status AS "rideStatus"
  FROM ride_passengers p
  JOIN rides r ON r.id = p.ride_id
 WHERE p.rider_id = $1 AND p.status IN ('CONFIRMED', 'PICKED_UP')`;

const CANCEL_SEAT_SQL = `
UPDATE ride_passengers SET status = 'CANCELLED', cancelled_at = now()
 WHERE id = $1 AND status = 'CONFIRMED'
RETURNING id`;

const CANCEL_RIDE_SQL = `
UPDATE rides SET status = 'CANCELLED', cancel_reason = $2, cancelled_at = now()
 WHERE id = $1 AND status NOT IN ('COMPLETED', 'CANCELLED')
RETURNING id`;

/** What a cancelled seat paid (S13): the fee, the part taken from its bKash payment, or why none. */
const RECORD_CANCEL_FEE_SQL = `
UPDATE ride_passengers
   SET cancel_fee_paisa = $2, cancel_fee_from_held_paisa = $3, cancel_fee_waived_reason = $4,
       cancel_fee_driver_id = $5
 WHERE id = $1`;

/** The driver who cancelled after accepting: a metric, not a strike (README §11). */
const RECORD_DRIVER_CANCEL_SQL = `UPDATE rides SET cancelled_by_driver_id = $2 WHERE id = $1`;

/**
 * A driver cancelled after accepting and the ride goes back to the search (S10): the ride is
 * REQUESTED again with no driver, and the waiting seats forget the driver's arrival and ETA.
 */
const RESET_FOR_REDISPATCH_SQL = `
UPDATE rides
   SET status = 'REQUESTED', driver_id = NULL, vehicle_id = NULL, accepted_at = NULL,
       cancelled_by_driver_id = $2
 WHERE id = $1 AND status IN ('ACCEPTED', 'ARRIVED')`;
/**
 * Join requests and driver invites (both are join_requests) still waiting on the ride: the driver
 * is gone, so nobody can answer them. EXPIRED is the status the table allows for it (PENDING > EXPIRED).
 */
const EXPIRE_PENDING_REQUESTS_SQL = `
UPDATE join_requests SET status = 'EXPIRED'
 WHERE ride_id = $1 AND status = 'PENDING'`;
const RESET_SEATS_FOR_REDISPATCH_SQL = `
UPDATE ride_passengers SET arrived_at = NULL, accepted_eta_seconds = NULL
 WHERE ride_id = $1 AND status = 'CONFIRMED'`;

/** Ends a shared ride whose last waiting seat closed after someone was already dropped off. */
const COMPLETE_RIDE_SQL = `
UPDATE rides SET status = 'COMPLETED', completed_at = now() WHERE id = $1`;

/** A rider's live seat (CONFIRMED or PICKED_UP) and the status of its ride. */
export interface LiveSeat {
  id: number;
  rideId: number;
  joinRequestId: number | null;
  rideStatus: string;
}

/** The ride a heading-home route offer starts when its first rider is accepted. */
export interface OfferRide {
  vehicleType: string;
  seats: number;
  driverId: number;
  vehicleId: number;
}

/** A new seat: the rider's stops and fare, locked in (a booking's own fare or a join request's quote). */
export interface NewSeat {
  rideId: number;
  riderId: number;
  joinRequestId: number | null;
  seats: number;
  pickupLat: number | string;
  pickupLng: number | string;
  dropLat: number | string;
  dropLng: number | string;
  distanceM: number;
  farePaisa: number;
  ceilingPaisa: number;
  pricingSnapshot: Record<string, unknown>;
}

/**
 * The rides and ride_passengers tables (trips owns them, doc/databaseSQL.md
 * section 1): the rider's bookings and cancels, and the steps of the seat
 * transaction that the sharing module runs through this service.
 */
@Injectable()
export class RidesService {
  constructor(
    private readonly pricingService: PricingService,
    private readonly dataSource: DataSource,
    private readonly payments: PaymentsService,
    private readonly seatRefunds: SeatRefundService,
    private readonly ledger: LedgerService,
    private readonly cancellationFees: CancellationFeeService,
    private readonly realtime: RealtimeService,
    private readonly floodCheck: FloodRouteCheck,
    private readonly dispatch: DispatchService,
    private readonly womenOnly: WomenOnlyService,
  ) {}

  private readonly logger = new Logger(RidesService.name);

  async getQuote(
    vehicleType: VehicleType = VehicleType.CAR,
    distanceKm: number = 5.0,
    isShared: boolean = false,
    pickup?: { lat: number; lng: number },
    drop?: { lat: number; lng: number },
  ) {
    const quote = await this.pricingService.calculateQuote(vehicleType, distanceKm, isShared, { pickup });
    // Flood check (S12): only when both ends are known; otherwise every vehicle type is offered.
    const route = pickup && drop ? await this.floodCheck.availability(pickup, drop) : undefined;
    return {
      ...quote,
      route_checked: route !== undefined,
      vehicle_types_offered: route?.offered ?? Object.values(VehicleType),
      blocked: route?.blocked ?? {},
    };
  }

  // ---------------------------------------------------------------- rides

  /**
   * Books a ride: a REQUESTED ride plus the rider's own seat (stops, locked
   * fare, ceiling, snapshot, PIN), in one transaction. A rider holds one live
   * seat at a time; booking again replaces their own still-REQUESTED ride
   * (cancelled as NO_DRIVER_FOUND), while a ride already under way is a 409.
   */
  async createRide(user: AuthUser, dto: CreateRideDto): Promise<RideView> {
    if (user.role !== Role.RIDER) {
      throw new ForbiddenException('Only riders can book a ride');
    }
    assertNotSuspended(user);
    const vehicleType = dto.vehicle_type ?? VehicleType.CAR;
    const isShared = dto.is_shared ?? false;
    const womenOnly = dto.women_only ?? false;
    const pickup = { lat: dto.origin_lat, lng: dto.origin_lng };
    const drop = { lat: dto.dest_lat, lng: dto.dest_lng };
    const distanceM = tripMeters(dto.distance_km, pickup, drop);
    if (distanceM <= 0) {
      throw new BadRequestException('Pickup and drop-off are the same place');
    }

    await this.floodCheck.assertOffered(vehicleType, pickup, drop); // 422 on deep water or a zone ban (S12)
    const price = await this.pricingService.priceTrip(vehicleType, distanceM, isShared, { pickup });
    const seats = 1;
    const seatsTotal = SEAT_CAPACITY[vehicleType];
    const seatsFree = isShared ? seatsTotal - seats : 0;
    const snapshot = {
      ...price.snapshot,
      originLabel: dto.origin ?? null,
      destinationLabel: dto.destination ?? null,
    };

    const view = await inTransaction(this.dataSource, async (tx) => {
      if (womenOnly) {
        await this.womenOnly.assertCanBook(tx, user.id, isShared); // R16: 400 when off or solo, 403 unless a woman
      }
      await this.releaseWaitingBooking(tx, user.id, 'NO_DRIVER_FOUND', true);
      const ride = (await tx.one<RideRow>(INSERT_RIDE_SQL, [
        vehicleType,
        isShared,
        seatsTotal,
        seatsFree,
        womenOnly,
      ]))!;
      await this.insertSeat(tx, {
        rideId: ride.id,
        riderId: user.id,
        joinRequestId: null,
        seats,
        pickupLat: pickup.lat,
        pickupLng: pickup.lng,
        dropLat: drop.lat,
        dropLng: drop.lng,
        distanceM,
        farePaisa: price.farePaisa,
        ceilingPaisa: price.ceilingPaisa,
        pricingSnapshot: snapshot,
      });
      if (this.dispatch.enabled) {
        await this.dispatch.startRun(tx, ride.id);
      }
      return this.loadRide(tx, ride.id, user);
    });
    if (this.dispatch.enabled) {
      await this.dispatch.advanceSoon(view.id); // the first offer goes out at once, after the commit
    }
    void this.realtime.rideChanged(view.id);
    return view;
  }

  /** Rides the user booked, joined or drives, newest first. */
  async findMyRides(user: AuthUser, page = 1, limit = 10): Promise<Page<RideView>> {
    const where = `r.driver_id = $1
       OR EXISTS (SELECT 1 FROM ride_passengers p WHERE p.ride_id = r.id AND p.rider_id = $1)`;
    const rides: RideRow[] = await this.dataSource.query(
      `SELECT r.* FROM rides r WHERE ${where} ORDER BY r.id DESC LIMIT $2 OFFSET $3`,
      [user.id, limit, (page - 1) * limit],
    );
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM rides r WHERE ${where}`,
      [user.id],
    );
    return { data: await this.withPassengers(rides, user), meta: { page, limit, total } };
  }

  /** Every ride on the platform, newest first (Admin / Support). */
  async findAllRides(
    user: AuthUser,
    status: RideStatus | undefined,
    page = 1,
    limit = 20,
  ): Promise<Page<RideView>> {
    const rides: RideRow[] = await this.dataSource.query(
      `SELECT * FROM rides WHERE ($1::ride_status IS NULL OR status = $1)
        ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [status ?? null, limit, (page - 1) * limit],
    );
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM rides WHERE ($1::ride_status IS NULL OR status = $1)`,
      [status ?? null],
    );
    return { data: await this.withPassengers(rides, user), meta: { page, limit, total } };
  }

  /** One ride, for the people on it (its riders and driver) and for staff. */
  async findOne(user: AuthUser, id: number): Promise<RideView> {
    const [ride]: RideRow[] = await this.dataSource.query('SELECT * FROM rides WHERE id = $1', [id]);
    if (!ride) {
      throw new NotFoundException(`Ride ${id} not found`);
    }
    const passengers = await this.passengersOf([ride.id]);
    const onRide = ride.driver_id === user.id || passengers.some((p) => p.rider_id === user.id);
    if (!onRide && !isStaff(user)) {
      throw new ForbiddenException('You are not on this ride');
    }
    return toRideView(ride, passengers, user, await this.driversOf([ride]));
  }

  /**
   * The driver cancels the whole ride (only while nobody is on board): the waiting
   * seats close, and the ride is cancelled (or completed, if someone was already
   * dropped off). A rider cancels their own seat before pickup: on a shared ride
   * the seat is freed for others; when no live seat is left, the ride is cancelled
   * (or completed, if someone was already dropped off).
   */
  async cancelRide(user: AuthUser, id: number): Promise<RideView & { cancellation: CancellationView }> {
    let closedSeats: number[] = [];
    let cancellation!: CancellationView;
    let withdrawn: Withdrawn[] = [];
    let redispatched = false;
    const view = await inTransaction(this.dataSource, async (tx) => {
      const ride = await tx.one<RideRow>('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [id]);
      if (!ride) {
        throw new NotFoundException(`Ride ${id} not found`);
      }
      const passengers = await tx.rows<PassengerRow>(
        'SELECT * FROM ride_passengers WHERE ride_id = $1 ORDER BY id FOR NO KEY UPDATE',
        [id],
      );
      // Who may cancel is checked before the ride's state, so an outsider can't learn it.
      const isDriver = ride.driver_id === user.id;
      if (!isDriver && !passengers.some((p) => p.rider_id === user.id)) {
        throw new ForbiddenException('You are not on this ride');
      }
      if (ride.status === 'COMPLETED' || ride.status === 'CANCELLED') {
        throw new ConflictException(`This ride is already ${ride.status.toLowerCase()}`);
      }

      if (isDriver) {
        if (passengers.some((p) => p.status === 'PICKED_UP')) {
          throw new ConflictException('Drop off every passenger before cancelling the ride');
        }
        if (this.canRedispatch(ride, passengers)) {
          // S10 (README §11): the rider keeps the booking and the search starts again at once, with
          // priority, never offering the ride to this driver again (their ACCEPTED offer stays on record).
          await tx.rows(RESET_SEATS_FOR_REDISPATCH_SQL, [id]);
          await tx.rows(RESET_FOR_REDISPATCH_SQL, [id, user.id]);
          await tx.rows(EXPIRE_PENDING_REQUESTS_SQL, [id]);
          await this.dispatch.startRun(tx, id, { priority: true });
          redispatched = true;
          closedSeats = [];
        } else {
          const cancelled = await tx.rows<{ id: number }>(
            `UPDATE ride_passengers SET status = 'CANCELLED', cancelled_at = now()
              WHERE ride_id = $1 AND status = 'CONFIRMED'
            RETURNING id`,
            [id],
          );
          // Someone already dropped off rode and paid: the ride happened, so it ends as
          // COMPLETED (as when its last rider cancels), not as a ride the driver cancelled.
          if (ride.status === 'IN_PROGRESS' && passengers.some((p) => p.status === 'DROPPED')) {
            await tx.rows(COMPLETE_RIDE_SQL, [id]);
          } else {
            await tx.rows(CANCEL_RIDE_SQL, [id, 'DRIVER_CANCELLED']);
          }
          closedSeats = cancelled.map((seat) => seat.id);
          // The rider pays nothing when the driver cancels; it is counted as the driver's metric.
          await tx.rows(RECORD_DRIVER_CANCEL_SQL, [id, user.id]);
        }
        this.logger.log(`Driver ${user.id} cancelled ride ${id} after accepting${redispatched ? ' (re-dispatched)' : ''}`);
        cancellation = driverCancelledView();
      } else {
        const seat = await this.cancelOwnSeat(tx, ride, passengers, user.id);
        closedSeats = [seat.id];
        cancellation = await this.chargeCancellationFee(tx, ride, seat);
        withdrawn = await this.dispatch.closeRun(tx, id); // a ride still searching stops offering
      }
      return this.loadRide(tx, id, user);
    });
    void this.realtime.rideChanged(id);
    this.dispatch.notifyWithdrawn(withdrawn);
    if (redispatched) {
      await this.dispatch.advanceSoon(id);
    }
    // After the commit: give back what the cancelled seats paid by bKash (FR-PA-4).
    this.seatRefunds.refundSoon(closedSeats, 'CANCELLED');
    return { ...view, cancellation };
  }

  /**
   * A driver's cancel sends the ride back to dispatch only when dispatch is on, the driver has not
   * reached the rider yet (ACCEPTED or ARRIVED, nobody on board) and the ride carries just the
   * booking rider: co-riders who joined, and routes a driver offered, still end as cancelled.
   */
  private canRedispatch(ride: RideRow, passengers: PassengerRow[]): boolean {
    if (!this.dispatch.enabled || (ride.status !== 'ACCEPTED' && ride.status !== 'ARRIVED')) {
      return false;
    }
    const live = passengers.filter((p) => p.status === 'CONFIRMED');
    return live.length > 0 && live.every((p) => p.join_request_id === null);
  }

  /**
   * What cancelling this seat would cost right now (the rider app warns before cancelling). It
   * answers as POST /rides/:id/cancel would at this moment, and changes nothing.
   */
  async cancelFeeQuote(user: AuthUser, id: number): Promise<CancellationView> {
    const [ride]: RideRow[] = await this.dataSource.query('SELECT * FROM rides WHERE id = $1', [id]);
    if (!ride) {
      throw new NotFoundException(`Ride ${id} not found`);
    }
    const passengers: PassengerRow[] = await this.dataSource.query(
      'SELECT * FROM ride_passengers WHERE ride_id = $1 ORDER BY id',
      [id],
    );
    const seat = passengers.find((p) => p.rider_id === user.id && LIVE_SEAT_STATUSES.includes(p.status));
    if (!seat && !passengers.some((p) => p.rider_id === user.id)) {
      // Not 403: that would tell a stranger which ride ids exist.
      throw new NotFoundException(`Ride ${id} not found`);
    }
    if (ride.status === 'COMPLETED' || ride.status === 'CANCELLED') {
      throw new ConflictException(`This ride is already ${ride.status.toLowerCase()}`);
    }
    if (!seat) {
      throw new ConflictException('Your seat on this ride is already closed');
    }
    if (seat.status === 'PICKED_UP') {
      throw new ConflictException('You are already on board: the driver ends your trip at drop-off');
    }
    return toCancellationView(await this.cancellationFees.assess(ride, seat));
  }

  /**
   * The fee for a seat just cancelled, posted in the cancel's own transaction (so the cancel and
   * the fee stand or fall together), and the seat's record of what it paid or why not.
   */
  private async chargeCancellationFee(tx: Tx, ride: RideRow, seat: PassengerRow): Promise<CancellationView> {
    const decision = await this.cancellationFees.assess(ride, seat);
    let fromHeldPaisa = 0;
    if (decision.feePaisa > 0) {
      const posted = await this.ledger.postCancellationFee(tx, {
        passengerId: seat.id,
        riderId: seat.rider_id,
        driverId: ride.driver_id!, // a fee needs an accepted ride, which has its driver
        feePaisa: decision.feePaisa,
      });
      fromHeldPaisa = posted.fromHeldPaisa;
    }
    await tx.rows(RECORD_CANCEL_FEE_SQL, [
      seat.id,
      decision.feePaisa,
      fromHeldPaisa,
      decision.waivedReason,
      decision.feePaisa > 0 ? ride.driver_id : null,
    ]);
    return toCancellationView(decision, fromHeldPaisa);
  }

  /**
   * Starts paying the rider's fare for this ride through bKash (digital-first, README §14):
   * the seat must be booked and not yet dropped off. Returns the payment with its checkoutUrl.
   */
  async startPayment(user: AuthUser, rideId: number): Promise<PaymentView> {
    const [seat]: { id: number; status: string; farePaisa: number }[] = await this.dataSource.query(
      `SELECT id, status, locked_fare_paisa AS "farePaisa" FROM ride_passengers
        WHERE ride_id = $1 AND rider_id = $2
        ORDER BY (status IN ('CONFIRMED', 'PICKED_UP')) DESC, id DESC
        LIMIT 1`,
      [rideId, user.id],
    );
    if (!seat) {
      const [ride]: { id: number }[] = await this.dataSource.query('SELECT id FROM rides WHERE id = $1', [rideId]);
      if (!ride) {
        throw new NotFoundException(`Ride ${rideId} not found`);
      }
      throw new ForbiddenException('You have no seat on this ride');
    }
    if (!LIVE_SEAT_STATUSES.includes(seat.status)) {
      throw new ConflictException(
        seat.status === 'DROPPED' ? 'This trip is over: the fare was settled at drop-off' : 'Your seat on this ride is closed',
      );
    }
    return this.payments.start({
      purpose: PaymentPurpose.RIDE_FARE,
      payerUserId: user.id,
      ridePassengerId: seat.id,
      amountPaisa: Number(seat.farePaisa),
    });
  }

  /** Cancels the rider's own seat; returns the seat as it was before. */
  private async cancelOwnSeat(
    tx: Tx,
    ride: RideRow,
    passengers: PassengerRow[],
    riderId: number,
  ): Promise<PassengerRow> {
    const mine = passengers.find(
      (p) => p.rider_id === riderId && LIVE_SEAT_STATUSES.includes(p.status),
    );
    if (!mine) {
      // cancelRide already checked that the rider has a seat on this ride.
      throw new ConflictException('Your seat on this ride is already closed');
    }
    if (mine.status === 'PICKED_UP') {
      throw new ConflictException('You are already on board: the driver ends your trip at drop-off');
    }
    await tx.rows(CANCEL_SEAT_SQL, [mine.id]);

    const othersLive = passengers.some(
      (p) => p.id !== mine.id && LIVE_SEAT_STATUSES.includes(p.status),
    );
    if (othersLive) {
      if (ride.is_shared) {
        await tx.rows('UPDATE rides SET seats_free = seats_free + $2 WHERE id = $1', [
          ride.id,
          mine.seats,
        ]);
      }
      return mine;
    }
    const someoneDropped = passengers.some((p) => p.status === 'DROPPED');
    if (someoneDropped && ride.status === 'IN_PROGRESS') {
      await tx.rows(COMPLETE_RIDE_SQL, [ride.id]);
    } else {
      await tx.rows(CANCEL_RIDE_SQL, [ride.id, 'RIDER_CANCELLED']);
    }
    return mine;
  }

  // ------------------------------------------------- seat transaction steps
  // The sharing module runs the seat transaction (doc/databaseSQL.md section 9)
  // and passes its Tx here, so rides and ride_passengers are written by their
  // owner in the same transaction.

  /** The rider's live seat, if any; inside a transaction when tx is given. */
  async findLiveSeat(riderId: number, tx?: Tx): Promise<LiveSeat | undefined> {
    if (tx) {
      return tx.one<LiveSeat>(FIND_LIVE_SEAT_SQL, [riderId]);
    }
    const [seat]: LiveSeat[] = await this.dataSource.query(FIND_LIVE_SEAT_SQL, [riderId]);
    return seat;
  }

  /** Step 1, heading home: the offer's driver starts an ACCEPTED shared ride with every offered seat free. */
  async startOfferRide(tx: Tx, offer: OfferRide): Promise<number> {
    const ride = (await tx.one<{ id: number }>(
      `INSERT INTO rides (vehicle_type, is_shared, seats_total, seats_free, status,
                          driver_id, vehicle_id, accepted_at)
       VALUES ($1, true, $2, $2, 'ACCEPTED', $3, $4, now())
       RETURNING id`,
      [offer.vehicleType, offer.seats, offer.driverId, offer.vehicleId],
    ))!;
    return ride.id;
  }

  /** Step 2: locks the rides in id order, the lock order every transaction uses. */
  async lockRides(tx: Tx, rideIds: number[]): Promise<RideRow[]> {
    return tx.rows<RideRow>('SELECT * FROM rides WHERE id = ANY($1) ORDER BY id FOR UPDATE', [
      rideIds,
    ]);
  }

  /**
   * Frees the rider for a new booking or seat (step 4 of the seat transaction,
   * and before a new booking). Only their own still-REQUESTED booking can be
   * released (seat first, then ride, because "one live seat per rider" is a
   * non-deferrable unique index). With failIfActive, a seat on a ride that is
   * already under way is a 409.
   */
  async releaseWaitingBooking(
    tx: Tx,
    riderId: number,
    reason: 'NO_DRIVER_FOUND' | 'JOINED_ANOTHER_RIDE',
    failIfActive: boolean,
  ): Promise<void> {
    const seat = await tx.one<LiveSeat>(FIND_LIVE_SEAT_SQL, [riderId]);
    if (!seat) {
      return;
    }
    const ownBooking = seat.joinRequestId === null;
    const ride = ownBooking
      ? await tx.one<RideRow>('SELECT * FROM rides WHERE id = $1 FOR UPDATE', [seat.rideId])
      : undefined;
    if (!ride || ride.status !== 'REQUESTED') {
      if (failIfActive) {
        throw new ConflictException(`You already have an active ride (ride ${seat.rideId})`);
      }
      return;
    }
    await tx.rows(CANCEL_SEAT_SQL, [seat.id]);
    await tx.rows(CANCEL_RIDE_SQL, [ride.id, reason]);
    // The ride is not searched any more: its open offers close (a hint to those drivers).
    this.dispatch.notifyWithdrawn(await this.dispatch.closeRun(tx, ride.id));
  }

  /**
   * Inserts a seat with its fare locked in and a new pickup PIN: a booking's own
   * seat, or step 5 of the seat transaction (the proposal becomes a seat).
   */
  async insertSeat(tx: Tx, seat: NewSeat): Promise<PassengerRow> {
    return (await tx.one<PassengerRow>(INSERT_PASSENGER_SQL, [
      seat.rideId,
      seat.riderId,
      seat.joinRequestId,
      seat.seats,
      seat.pickupLat,
      seat.pickupLng,
      seat.dropLat,
      seat.dropLng,
      seat.distanceM,
      seat.farePaisa,
      seat.ceilingPaisa,
      JSON.stringify(seat.pricingSnapshot),
      newPickupPin(),
    ]))!;
  }

  /** Step 6: takes the seats (ck_rides_seats_free backstops a race). */
  async takeSeats(tx: Tx, rideId: number, seats: number): Promise<void> {
    await tx.rows('UPDATE rides SET seats_free = seats_free - $2 WHERE id = $1', [rideId, seats]);
  }

  /**
   * R9 (FR-SH-4): the solo rider agreed to share. The ride becomes shared with the rest of the
   * vehicle's seats free, and the seat's fare drops to the shared fare (never up: LEAST). The caller
   * holds the ride's lock. A bKash payment above the new fare is refunded at drop-off (OVERPAID).
   */
  async openForSharing(
    tx: Tx,
    rideId: number,
    passengerId: number,
    farePaisa: number,
    snapshot: Record<string, unknown>,
  ): Promise<void> {
    const seat = await tx.one<{ seats: number }>(
      `UPDATE ride_passengers
          SET locked_fare_paisa = LEAST(locked_fare_paisa, $3::bigint),
              pricing_snapshot = pricing_snapshot || $4::jsonb
        WHERE id = $2 AND ride_id = $1 AND status IN ('CONFIRMED', 'PICKED_UP')
       RETURNING seats`,
      [rideId, passengerId, farePaisa, JSON.stringify(snapshot)],
    );
    if (!seat) {
      throw new ConflictException('This seat is no longer on the ride');
    }
    await tx.rows(
      `UPDATE rides SET is_shared = true, seats_free = seats_total - $2 WHERE id = $1 AND NOT is_shared`,
      [rideId, seat.seats],
    );
  }

  // ---------------------------------------------------------------- helpers

  private async passengersOf(rideIds: number[]): Promise<PassengerRow[]> {
    if (rideIds.length === 0) {
      return [];
    }
    const passengers: PassengerRow[] = await this.dataSource.query(PASSENGERS_SQL, [rideIds]);
    const dropped = passengers.filter((p) => p.status === 'DROPPED').map((p) => p.id);
    if (dropped.length === 0) {
      return passengers;
    }
    const payments = await this.ledger.seatPayments(dropped);
    return passengers.map((p) => ({ ...p, payment: payments.get(p.id) }));
  }

  private async driversOf(rides: RideRow[]): Promise<DriverRow[]> {
    const ids = rides.filter((r) => r.driver_id !== null).map((r) => r.id);
    return ids.length === 0 ? [] : this.dataSource.query(DRIVERS_SQL, [ids]);
  }

  private async withPassengers(rides: RideRow[], user: AuthUser): Promise<RideView[]> {
    const passengers = await this.passengersOf(rides.map((r) => r.id));
    const drivers = await this.driversOf(rides);
    return rides.map((ride) => toRideView(ride, passengers, user, drivers));
  }

  private async loadRide(tx: Tx, id: number, user: AuthUser): Promise<RideView> {
    const ride = (await tx.one<RideRow>('SELECT * FROM rides WHERE id = $1', [id]))!;
    const passengers = await tx.rows<PassengerRow>(PASSENGERS_SQL, [[id]]);
    const drivers = ride.driver_id === null ? [] : await tx.rows<DriverRow>(DRIVERS_SQL, [[id]]);
    return toRideView(ride, passengers, user, drivers);
  }
}
