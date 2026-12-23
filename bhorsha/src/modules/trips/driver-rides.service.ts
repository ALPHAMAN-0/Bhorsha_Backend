import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  DataSource,
  QueryFailedError,
  QueryResult,
  QueryRunner,
} from 'typeorm';
import { paisaToTk, tkToPaisa } from '../../common/money.js';
import { assertNotSuspended, suspendedUntilOf } from '../../common/suspension.js';
import { runInTransaction, Tx } from '../../common/transaction.js';
import { DispatchService, type Withdrawn } from '../dispatch/dispatch.service.js';
import type { OfferView } from '../dispatch/offer-view.js';
import { DriversService } from '../fleet/drivers.service.js';
import { DriverAvailability } from '../fleet/entities/driver-profile.entity.js';
import { headsHome } from '../fleet/heading-home.js';
import { HeadingHomeService } from '../fleet/heading-home.service.js';
import { VehiclesService } from '../fleet/vehicles.service.js';
import { TransferKind } from '../ledger/accounts.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { commissionOf, jamProtection } from '../ledger/postings.js';
import { jamProtectionPaisa } from '../pricing/jam-protection.js';
import { type Breadcrumb, reachedDropoffAt } from './jam-arrival.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { toSettlementView } from '../ledger/payment-views.js';
import { CancellationPolicy } from './cancellation-policy.js';
import { fareLegsAtDropOff } from './ride-legs.queries.js';
import { SeatRefundService } from './seat-refund.service.js';
import { TripReceiptService } from './trip-receipt.service.js';
import { RUNNING_RIDE_STATUSES } from './trip-views.js';

const SEARCH_RADIUS_KM = 3;
/**
 * A ride request older than this is not shown to drivers and can't be accepted: its rider has
 * most likely given up, and a driver accepting it would drive to someone who left.
 */
const OPEN_REQUEST_WINDOW = '10 minutes';
const MAX_RESULTS = 20;
const ACTIVE_RIDE_INDEX = 'uq_rides_one_active_per_driver';
/** How long the driver waits at a pickup before a missing rider is a no-show (README §12). */
const NO_SHOW_WAIT = '5 minutes';

/**
 * With dispatch on (S10) the offer's own expiry guards the accept, so a retried or re-dispatched
 * ride is not refused for being booked long ago: the window is lifted.
 */
const NO_OPEN_WINDOW = '36500 days';

const OPEN_RIDES_SQL = `
SELECT r.id AS "rideId",
       r.vehicle_type AS "vehicleType",
       r.is_shared AS "isShared",
       r.seats_free AS "seatsFree",
       p.locked_fare_paisa AS "farePaisa",
       round(d.km::numeric, 2) AS "distanceKm",
       p.pickup_lat AS "pickupLat", p.pickup_lng AS "pickupLng", p.drop_lat AS "dropLat", p.drop_lng AS "dropLng"
  FROM rides r
  JOIN ride_passengers p
    ON p.ride_id = r.id AND p.status = 'CONFIRMED' AND p.join_request_id IS NULL
 CROSS JOIN LATERAL (
   SELECT 6371 * 2 * asin(sqrt(
            power(sin(radians(p.pickup_lat - $1::numeric) / 2), 2)
          + cos(radians($1::numeric)) * cos(radians(p.pickup_lat))
          * power(sin(radians(p.pickup_lng - $2::numeric) / 2), 2))) AS km
 ) d
 WHERE r.status = 'REQUESTED'
   AND r.vehicle_type = ANY ($3::vehicle_type[])
   AND r.created_at > now() - $4::interval
   AND p.pickup_lat BETWEEN $1::numeric - 0.027 AND $1::numeric + 0.027
   AND p.pickup_lng BETWEEN $2::numeric - 0.030 AND $2::numeric + 0.030
   AND d.km <= $5
 ORDER BY d.km
 LIMIT $6`;

const LOCK_RIDE_SQL = `
SELECT id, status, vehicle_type AS "vehicleType", driver_id AS "driverId", version
  FROM rides
 WHERE id = $1
   FOR UPDATE`;

const FIND_VEHICLE_SQL = `
SELECT id
  FROM vehicles
 WHERE driver_id = $1 AND type = $2 AND deleted_at IS NULL
 ORDER BY id
 LIMIT 1
   FOR SHARE`;

const ACCEPT_RIDE_SQL = `
UPDATE rides
   SET status = 'ACCEPTED', driver_id = $2, vehicle_id = $3, accepted_at = now()
 WHERE id = $1 AND status = 'REQUESTED' AND version = $4
   AND created_at > now() - $5::interval
RETURNING id AS "rideId", status, vehicle_type AS "vehicleType", is_shared AS "isShared",
          seats_free AS "seatsFree", driver_id AS "driverId", vehicle_id AS "vehicleId",
          accepted_at AS "acceptedAt", version`;

const MARK_ARRIVAL_SQL = `
UPDATE ride_passengers
   SET arrived_at = now()
 WHERE id = (SELECT id
               FROM ride_passengers
              WHERE ride_id = $1 AND status = 'CONFIRMED' AND arrived_at IS NULL
              ORDER BY id
              LIMIT 1
                FOR NO KEY UPDATE)
RETURNING id AS "passengerId", arrived_at AS "arrivedAt"`;

const MOVE_TO_ARRIVED_SQL = `
UPDATE rides
   SET status = 'ARRIVED'
 WHERE id = $1 AND status = 'ACCEPTED' AND version = $2`;

/*
 * Seats are locked FOR NO KEY UPDATE, not FOR UPDATE: a bKash payment confirmed at this moment
 * holds its payment row and inserts ledger rows that reference the seat (a key-share lock), while
 * the drop-off holds the seat and waits for that payment row. With FOR UPDATE they would deadlock.
 */
const LOCK_PASSENGER_SQL = `
SELECT id, status, arrived_at IS NOT NULL AS "hasArrived", pickup_pin = $3 AS "pinMatches"
  FROM ride_passengers
 WHERE id = $1 AND ride_id = $2
   FOR NO KEY UPDATE`;

const PICK_UP_SQL = `
UPDATE ride_passengers
   SET status = 'PICKED_UP', picked_up_at = now()
 WHERE id = $1 AND status = 'CONFIRMED' AND pickup_pin = $2
RETURNING id AS "passengerId", status AS "passengerStatus", picked_up_at AS "pickedUpAt"`;

const START_RIDE_SQL = `
UPDATE rides
   SET status = 'IN_PROGRESS', started_at = now()
 WHERE id = $1 AND status = 'ARRIVED' AND version = $2`;

const DROP_OFF_SQL = `
UPDATE ride_passengers
   SET status = 'DROPPED', dropped_at = now()
 WHERE id = $1 AND status = 'PICKED_UP'
RETURNING id AS "passengerId", status AS "passengerStatus", seats, rider_id AS "riderId",
          locked_fare_paisa AS "farePaisa", pricing_snapshot AS "pricingSnapshot",
          pickup_lat AS "pickupLat", pickup_lng AS "pickupLng",
          drop_lat AS "dropLat", drop_lng AS "dropLng",
          picked_up_at AS "pickedUpAt", dropped_at AS "droppedAt"`;

/** The breadcrumbs of a ride around a drop-off point (a box wider than 150 m; jam-arrival.ts measures). */
const NEAR_DROPOFF_BREADCRUMBS_SQL = `
SELECT lat::float8 AS lat, lng::float8 AS lng, recorded_at AS "recordedAt"
  FROM ride_breadcrumbs
 WHERE ride_id = $1
   AND recorded_at BETWEEN $2 AND $3
   AND lat BETWEEN $4::float8 - 0.003 AND $4::float8 + 0.003
   AND lng BETWEEN $5::float8 - 0.003 AND $5::float8 + 0.003
 ORDER BY recorded_at`;

/** A seat this driver dropped off recently: change can be recorded only soon after the fare. */
const LOCK_DROPPED_SEAT_SQL = `
SELECT p.id, p.status, p.rider_id AS "riderId", p.dropped_at > now() - $3::interval AS "recent"
  FROM ride_passengers p
 WHERE p.id = $1 AND p.ride_id = $2
   FOR NO KEY UPDATE`;

/** Change can be recorded up to this long after the drop-off. */
const CHANGE_WINDOW = '30 minutes';

const COUNT_LIVE_PASSENGERS_SQL = `
SELECT count(*)::int AS "live"
  FROM ride_passengers
 WHERE ride_id = $1 AND status IN ('CONFIRMED', 'PICKED_UP')`;

const FINISH_DROP_OFF_SQL = `
UPDATE rides
   SET seats_free   = CASE WHEN is_shared THEN seats_free + $3 ELSE seats_free END,
       status       = CASE WHEN $4::boolean THEN 'COMPLETED'::ride_status ELSE status END,
       completed_at = CASE WHEN $4::boolean THEN now() ELSE completed_at END
 WHERE id = $1 AND status = 'IN_PROGRESS' AND version = $2
RETURNING status AS "rideStatus", seats_free AS "seatsFree"`;

const LOCK_WAITING_PASSENGER_SQL = `
SELECT id, status, seats,
       arrived_at IS NOT NULL AS "hasArrived",
       GREATEST(0, ceil(extract(epoch FROM arrived_at + $3::interval - now())))::int AS "waitLeftSeconds"
  FROM ride_passengers
 WHERE id = $1 AND ride_id = $2
   FOR NO KEY UPDATE`;

const MARK_NO_SHOW_SQL = `
UPDATE ride_passengers
   SET status = 'NO_SHOW', cancelled_at = now()
 WHERE id = $1 AND status = 'CONFIRMED'
RETURNING id AS "passengerId", status AS "passengerStatus", cancelled_at AS "noShowAt"`;

const FREE_SEATS_SQL = `
UPDATE rides
   SET seats_free = CASE WHEN is_shared THEN seats_free + $2 ELSE seats_free END
 WHERE id = $1
RETURNING seats_free AS "seatsFree"`;

const COMPLETE_RIDE_SQL = `
UPDATE rides SET status = 'COMPLETED', completed_at = now() WHERE id = $1`;

// ride_cancel_reason has no NO_SHOW value; the seat itself says NO_SHOW.
const CANCEL_AFTER_NO_SHOW_SQL = `
UPDATE rides
   SET status = 'CANCELLED', cancel_reason = 'RIDER_CANCELLED', cancelled_at = now()
 WHERE id = $1`;

interface OpenRideRow {
  rideId: number;
  vehicleType: string;
  isShared: boolean;
  seatsFree: number;
  farePaisa: string;
  distanceKm: string;
  pickupLat: string;
  pickupLng: string;
  dropLat: string;
  dropLng: string;
}

export interface OpenRide {
  rideId: number;
  vehicleType: string;
  isShared: boolean;
  seatsFree: number;
  fareTk: number;
  /** Straight-line distance from the driver to the pickup. */
  distanceKm: number;
  /** Only with dispatch on: the offer behind this ride (FR-MA-2). */
  offer?: OfferView;
}

interface LockedRide {
  id: number;
  status: string;
  vehicleType: string;
  driverId: number | null;
  version: number;
}

export interface AcceptedRide {
  rideId: number;
  status: string;
  vehicleType: string;
  isShared: boolean;
  seatsFree: number;
  driverId: number;
  vehicleId: number;
  acceptedAt: Date;
  version: number;
}

export interface Arrival {
  rideId: number;
  status: string;
  passengerId: number;
  arrivedAt: Date;
}

interface LockedPassenger {
  id: number;
  status: string;
  hasArrived: boolean;
  pinMatches: boolean;
}

export interface Pickup {
  rideId: number;
  rideStatus: string;
  passengerId: number;
  passengerStatus: string;
  pickedUpAt: Date;
}

interface DroppedPassenger {
  passengerId: number;
  passengerStatus: string;
  seats: number;
  riderId: number;
  farePaisa: string;
  pricingSnapshot: Record<string, unknown>;
  pickupLat: string | number;
  pickupLng: string | number;
  dropLat: string | number;
  dropLng: string | number;
  pickedUpAt: Date;
  droppedAt: Date;
}

interface RideAfterSeatClosed {
  rideStatus: string;
  seatsFree: number;
}

interface WaitingPassenger {
  id: number;
  status: string;
  seats: number;
  hasArrived: boolean;
  /** Seconds the driver must still wait; null before arriving. */
  waitLeftSeconds: number | null;
}

export interface NoShow {
  rideId: number;
  rideStatus: string;
  seatsFree: number;
  passengerId: number;
  passengerStatus: string;
  noShowAt: Date;
}

export interface DropOff {
  rideId: number;
  rideStatus: string;
  seatsFree: number;
  passengerId: number;
  passengerStatus: string;
  fareTk: number;
  droppedAt: Date;
  /** What the platform paid the driver for a jam on this trip (FR-PR-5); 0 when there was none. */
  jamProtectionTk: number;
  /** How the fare was settled in the ledger, and how much cash to take from the rider. */
  payment: ReturnType<typeof toSettlementView>;
}

export interface ChangeRecorded {
  rideId: number;
  passengerId: number;
  riderId: number;
  changeTk: number;
  /** False when change for this seat was already recorded: nothing changed. */
  recorded: boolean;
}

/** An offer in the shape of GET /rides/open (the driver app's list), with the offer's details. */
function openRideOf(offer: OfferView): OpenRide {
  return {
    rideId: offer.rideId,
    vehicleType: offer.vehicleType,
    isShared: offer.isShared,
    seatsFree: offer.seatsFree,
    fareTk: offer.fareTk,
    distanceKm: offer.pickupDistanceKm,
    offer,
  };
}

/** The commission rate locked in a seat's pricing snapshot, or the default for older seats. */
export function commissionBpsOf(
  snapshot: Record<string, unknown> | null,
  fallback: number,
): number {
  const bps = snapshot?.commissionBps;
  return typeof bps === 'number' &&
    Number.isInteger(bps) &&
    bps >= 0 &&
    bps <= 10_000
    ? bps
    : fallback;
}

/** The driver typed a PIN that is not the passenger's. The controller limits how often. */
export class WrongPinException extends BadRequestException {
  constructor() {
    super('Wrong PIN');
  }
}

@Injectable()
export class DriverRidesService {
  constructor(
    private readonly driversService: DriversService,
    private readonly vehiclesService: VehiclesService,
    private readonly dataSource: DataSource,
    private readonly tripReceiptService: TripReceiptService,
    private readonly ledger: LedgerService,
    private readonly seatRefunds: SeatRefundService,
    private readonly cancellationPolicy: CancellationPolicy,
    private readonly realtime: RealtimeService,
    private readonly dispatch: DispatchService,
    @Optional() private readonly headingHome?: HeadingHomeService,
  ) {}

  async findOpen(userId: number): Promise<OpenRide[]> {
    const profile = await this.driversService.findMe(userId);
    if (profile.status !== DriverAvailability.ONLINE) {
      throw new ForbiddenException('Go online to see open rides');
    }
    if (suspendedUntilOf(profile.user)) {
      return [];
    }
    if (this.dispatch.enabled) {
      // S10: a driver sees only the rides offered to them, not every open request.
      return (await this.dispatch.myOffers(userId)).map(openRideOf);
    }
    if (profile.lastLat === null || profile.lastLng === null) {
      throw new ConflictException('Send your location first');
    }

    const types = await this.vehiclesService.typesOf(userId);
    if (types.length === 0) {
      return [];
    }

    const rows: OpenRideRow[] = await this.dataSource.query(OPEN_RIDES_SQL, [
      profile.lastLat,
      profile.lastLng,
      types,
      OPEN_REQUEST_WINDOW,
      SEARCH_RADIUS_KM,
      MAX_RESULTS,
    ]);

    // R8: with "heading home" on, only the requests that take the driver towards home.
    const home = (await this.headingHome?.destinationOf(userId)) ?? null;
    const fitting = home
      ? rows.filter((r) =>
          headsHome(
            { lat: Number(r.pickupLat), lng: Number(r.pickupLng) },
            { lat: Number(r.dropLat), lng: Number(r.dropLng) },
            home,
          ),
        )
      : rows;

    return fitting.map(({ farePaisa, pickupLat: _pl, pickupLng: _pg, dropLat: _dl, dropLng: _dg, ...row }) => ({
      ...row,
      fareTk: paisaToTk(farePaisa),
      distanceKm: Number(row.distanceKm),
    }));
  }

  async accept(userId: number, rideId: number): Promise<AcceptedRide> {
    const profile = await this.driversService.findMe(userId);
    if (profile.status !== DriverAvailability.ONLINE) {
      throw new ForbiddenException('Go online to accept rides');
    }
    assertNotSuspended(profile.user);

    let withdrawn: Withdrawn[] = [];
    const accepted = await runInTransaction(this.dataSource, async (runner) => {
      const ride = await this.lockRide(runner, rideId);
      if (ride.status !== 'REQUESTED') {
        throw new ConflictException('Ride is no longer available');
      }
      // S10: only a driver holding an open offer may accept. The ride row is locked, so of
      // several drivers offered at once (a wave) exactly one gets here first.
      const offerId = this.dispatch.enabled
        ? await this.dispatch.claimOffer(new Tx(runner), rideId, userId)
        : null;
      const vehicleId = await this.findVehicleFor(
        runner,
        userId,
        ride.vehicleType,
      );
      const accepted = await this.markAccepted(runner, ride, userId, vehicleId);
      await this.storeAcceptedEta(runner, rideId, profile);
      if (offerId !== null) {
        withdrawn = await this.dispatch.markAccepted(new Tx(runner), rideId, userId, offerId);
      }
      return accepted;
    });
    void this.realtime.rideChanged(rideId); // hint to the ride's room, after the commit
    this.dispatch.notifyWithdrawn(withdrawn); // the other drivers offered this ride are told
    return accepted;
  }

  async arrive(userId: number, rideId: number): Promise<Arrival> {
    await this.driversService.findMe(userId);

    const arrival = await runInTransaction(this.dataSource, async (runner) => {
      const ride = await this.lockRideForPickup(runner, rideId, userId);
      const result: QueryResult = await runner.query(
        MARK_ARRIVAL_SQL,
        [rideId],
        true,
      );
      if (result.records.length === 0) {
        throw new ConflictException('No passenger is waiting for a pickup');
      }
      const status = await this.moveToArrived(runner, ride);
      return { rideId, status, ...result.records[0] } as Arrival;
    });
    void this.realtime.rideChanged(rideId);
    return arrival;
  }

  async pickup(
    userId: number,
    rideId: number,
    passengerId: number,
    pin: string,
  ): Promise<Pickup> {
    await this.driversService.findMe(userId);

    const pickedUp = await runInTransaction(this.dataSource, async (runner) => {
      const ride = await this.lockRideForPickup(runner, rideId, userId);
      await this.checkPassenger(runner, rideId, passengerId, pin);
      const result: QueryResult = await runner.query(
        PICK_UP_SQL,
        [passengerId, pin],
        true,
      );
      if (result.records.length === 0) {
        throw new ConflictException(
          'This passenger is not waiting for a pickup',
        );
      }
      const rideStatus = await this.startRide(runner, ride);
      return { rideId, rideStatus, ...result.records[0] } as Pickup;
    });
    void this.realtime.rideChanged(rideId);
    return pickedUp;
  }

  async dropoff(
    userId: number,
    rideId: number,
    passengerId: number,
  ): Promise<DropOff> {
    await this.driversService.findMe(userId);

    const dropOff = await runInTransaction(this.dataSource, async (runner) => {
      const ride = await this.lockOwnRide(runner, rideId, userId);
      if (ride.status !== 'IN_PROGRESS') {
        throw new ConflictException('This ride is not in progress');
      }
      const passenger = await this.lockPassenger(runner, rideId, passengerId);
      if (passenger.status !== 'PICKED_UP') {
        throw new ConflictException('This passenger is not on board');
      }
      const dropped = await this.dropPassenger(runner, passengerId);
      const rideAfter = await this.finishDropOff(runner, ride, dropped.seats);
      // The fare is settled in the same transaction as the drop-off (README §14).
      const commissionBps = commissionBpsOf(
        dropped.pricingSnapshot,
        this.ledger.defaultCommissionBps,
      );
      // R13: after a breakdown handover the fare is split by the metres each driver drove.
      const legs = await fareLegsAtDropOff(
        new Tx(runner),
        rideId,
        {
          pickup: { lat: Number(dropped.pickupLat), lng: Number(dropped.pickupLng) },
          pickedUpAt: dropped.pickedUpAt,
        },
        { lat: Number(dropped.dropLat), lng: Number(dropped.dropLng) },
        userId,
      );
      const settlement = await this.ledger.settleFare(new Tx(runner), {
        passengerId: dropped.passengerId,
        riderId: dropped.riderId,
        farePaisa: Number(dropped.farePaisa),
        commissionBps,
        legs,
      });
      // Jam protection (FR-PR-5): the platform pays the driver for a trip far slower than predicted.
      const jamPaisa = await this.payJamProtection(
        new Tx(runner),
        userId,
        rideId,
        dropped,
        commissionBps,
      );
      return {
        rideId,
        ...rideAfter,
        passengerId: dropped.passengerId,
        passengerStatus: dropped.passengerStatus,
        fareTk: paisaToTk(dropped.farePaisa),
        droppedAt: dropped.droppedAt,
        jamProtectionTk: paisaToTk(jamPaisa),
        payment: toSettlementView(settlement),
      };
    });
    void this.realtime.rideChanged(rideId);
    // Sent after the commit, so a failed email can never undo the drop-off.
    // Not awaited: the driver does not wait for the mail server.
    void this.tripReceiptService.send(passengerId);
    if (dropOff.payment.overpaidTk > 0) {
      // Paid by bKash above a fare that came down: the difference goes back.
      this.seatRefunds.refundSoon([passengerId], 'OVERPAID');
    }
    return dropOff;
  }

  /**
   * The rider did not come. After the driver has waited NO_SHOW_WAIT at their
   * pickup, the seat closes as NO_SHOW and is freed (README §12). If nobody is
   * left on the ride, it ends: completed when someone was already dropped off,
   * otherwise cancelled.
   */
  async noShow(
    userId: number,
    rideId: number,
    passengerId: number,
  ): Promise<NoShow> {
    await this.driversService.findMe(userId);

    const noShow = await runInTransaction(this.dataSource, async (runner) => {
      const ride = await this.lockRideForPickup(runner, rideId, userId);
      const passenger = await this.checkWaitedLongEnough(
        runner,
        rideId,
        passengerId,
      );
      const marked: QueryResult<
        Omit<NoShow, 'rideId' | 'rideStatus' | 'seatsFree'>
      > = await runner.query(MARK_NO_SHOW_SQL, [passengerId], true);
      const rideAfter = await this.closeSeatAfterNoShow(
        runner,
        ride,
        passenger.seats,
      );
      return { rideId, ...rideAfter, ...marked.records[0] };
    });
    void this.realtime.rideChanged(rideId);
    // After the commit: a no-show's bKash payment goes back in full (a no-show carries no fee).
    this.seatRefunds.refundSoon([passengerId], 'NO_SHOW');
    return noShow;
  }

  /**
   * The driver couldn't give the rider change after a cash fare (FR-PA-2): the change becomes
   * the rider's ride credit, and the driver owes it to the platform. Once per seat, within 30
   * minutes of the drop-off.
   */
  async recordChange(
    userId: number,
    rideId: number,
    passengerId: number,
    changeTk: number,
  ): Promise<ChangeRecorded> {
    if (!this.ledger.changeAsCredit) {
      throw new ForbiddenException(
        'Keeping change as ride credit is switched off',
      );
    }
    const amountPaisa = tkToPaisa(changeTk);
    if (amountPaisa <= 0 || amountPaisa > this.ledger.maxChangePaisa) {
      throw new BadRequestException(
        `changeTk must be above 0 and at most ${paisaToTk(this.ledger.maxChangePaisa)}`,
      );
    }
    await this.driversService.findMe(userId);

    return runInTransaction(this.dataSource, async (runner) => {
      const ride = await this.lockRide(runner, rideId);
      const rows: {
        id: number;
        status: string;
        riderId: number;
        recent: boolean;
      }[] = await runner.query(LOCK_DROPPED_SEAT_SQL, [
        passengerId,
        rideId,
        CHANGE_WINDOW,
      ]);
      const seat = rows[0];
      if (!seat) {
        throw new NotFoundException(
          `Passenger ${passengerId} is not on ride ${rideId}`,
        );
      }
      // The driver who took the cash owes the change: the one who dropped the passenger off
      // (after a breakdown handover, not necessarily the ride's driver now).
      const tx = new Tx(runner);
      const settlement = await this.ledger.fareSettlement(tx, passengerId);
      if ((settlement.collectedBy ?? ride.driverId) !== userId) {
        throw new ForbiddenException(
          'Only the driver who collected the fare can record change',
        );
      }
      if (seat.status !== 'DROPPED') {
        throw new ConflictException('Drop the passenger off first');
      }
      if (!seat.recent) {
        throw new ConflictException(
          `Change can be recorded only within ${CHANGE_WINDOW} of the drop-off`,
        );
      }
      if (settlement.bkash && !settlement.cash) {
        throw new ConflictException(
          'The fare was paid by bKash: there is no change to record',
        );
      }
      const already = await this.ledger.changeRecorded(tx, passengerId);
      if (already !== null) {
        // Once per seat: answer with what was recorded the first time.
        return {
          rideId,
          passengerId,
          riderId: seat.riderId,
          changeTk: paisaToTk(already),
          recorded: false,
        };
      }
      const posted = await this.ledger.recordChange(tx, {
        passengerId,
        riderId: seat.riderId,
        driverId: userId,
        amountPaisa,
        createdBy: userId,
      });
      return {
        rideId,
        passengerId,
        riderId: seat.riderId,
        changeTk,
        recorded: posted.created,
      };
    });
  }

  private async lockRide(
    runner: QueryRunner,
    rideId: number,
  ): Promise<LockedRide> {
    const rows: LockedRide[] = await runner.query(LOCK_RIDE_SQL, [rideId]);
    if (rows.length === 0) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    return rows[0];
  }

  private async lockOwnRide(
    runner: QueryRunner,
    rideId: number,
    userId: number,
  ): Promise<LockedRide> {
    const ride = await this.lockRide(runner, rideId);
    if (ride.driverId !== userId) {
      throw new ForbiddenException('This ride belongs to another driver');
    }
    return ride;
  }

  private async lockRideForPickup(
    runner: QueryRunner,
    rideId: number,
    userId: number,
  ): Promise<LockedRide> {
    const ride = await this.lockOwnRide(runner, rideId, userId);
    if (!RUNNING_RIDE_STATUSES.includes(ride.status)) {
      throw new ConflictException('This ride is not waiting for a pickup');
    }
    return ride;
  }

  private async lockPassenger(
    runner: QueryRunner,
    rideId: number,
    passengerId: number,
    pin: string | null = null,
  ): Promise<LockedPassenger> {
    const rows: LockedPassenger[] = await runner.query(LOCK_PASSENGER_SQL, [
      passengerId,
      rideId,
      pin,
    ]);
    if (rows.length === 0) {
      throw new NotFoundException(
        `Passenger ${passengerId} is not on ride ${rideId}`,
      );
    }
    return rows[0];
  }

  private async checkPassenger(
    runner: QueryRunner,
    rideId: number,
    passengerId: number,
    pin: string,
  ): Promise<void> {
    const passenger = await this.lockPassenger(
      runner,
      rideId,
      passengerId,
      pin,
    );
    if (passenger.status !== 'CONFIRMED') {
      throw new ConflictException('This passenger is not waiting for a pickup');
    }
    if (!passenger.hasArrived) {
      throw new ConflictException('Arrive at the pickup first');
    }
    if (!passenger.pinMatches) {
      throw new WrongPinException();
    }
  }

  private async checkWaitedLongEnough(
    runner: QueryRunner,
    rideId: number,
    passengerId: number,
  ): Promise<WaitingPassenger> {
    const rows: WaitingPassenger[] = await runner.query(
      LOCK_WAITING_PASSENGER_SQL,
      [passengerId, rideId, NO_SHOW_WAIT],
    );
    const passenger = rows[0];
    if (!passenger) {
      throw new NotFoundException(
        `Passenger ${passengerId} is not on ride ${rideId}`,
      );
    }
    if (passenger.status !== 'CONFIRMED') {
      throw new ConflictException('This passenger is not waiting for a pickup');
    }
    if (!passenger.hasArrived) {
      throw new ConflictException('Arrive at the pickup first');
    }
    if (passenger.waitLeftSeconds !== null && passenger.waitLeftSeconds > 0) {
      throw new ConflictException(
        `Wait ${passenger.waitLeftSeconds} more seconds before marking a no-show`,
      );
    }
    return passenger;
  }

  /** Frees the seat; if nobody is left to pick up or drop off, the ride ends. */
  private async closeSeatAfterNoShow(
    runner: QueryRunner,
    ride: LockedRide,
    seats: number,
  ): Promise<RideAfterSeatClosed> {
    const freed: QueryResult<{ seatsFree: number }> = await runner.query(
      FREE_SEATS_SQL,
      [ride.id, seats],
      true,
    );
    const seatsFree = freed.records[0].seatsFree;
    const rows: { live: number }[] = await runner.query(
      COUNT_LIVE_PASSENGERS_SQL,
      [ride.id],
    );
    if (rows[0].live > 0) {
      return { rideStatus: ride.status, seatsFree };
    }
    // Someone on board means IN_PROGRESS; they have all been dropped off by now.
    if (ride.status === 'IN_PROGRESS') {
      await runner.query(COMPLETE_RIDE_SQL, [ride.id]);
      return { rideStatus: 'COMPLETED', seatsFree };
    }
    await runner.query(CANCEL_AFTER_NO_SHOW_SQL, [ride.id]);
    return { rideStatus: 'CANCELLED', seatsFree };
  }

  private async findVehicleFor(
    runner: QueryRunner,
    userId: number,
    vehicleType: string,
  ): Promise<number> {
    const rows: { id: number }[] = await runner.query(FIND_VEHICLE_SQL, [
      userId,
      vehicleType,
    ]);
    if (rows.length === 0) {
      throw new ConflictException(
        `You need an active ${vehicleType} for this ride`,
      );
    }
    return rows[0].id;
  }

  private async markAccepted(
    runner: QueryRunner,
    ride: LockedRide,
    userId: number,
    vehicleId: number,
  ): Promise<AcceptedRide> {
    try {
      const result: QueryResult<AcceptedRide> = await runner.query(
        ACCEPT_RIDE_SQL,
        [
          ride.id,
          userId,
          vehicleId,
          ride.version,
          this.dispatch.enabled ? NO_OPEN_WINDOW : OPEN_REQUEST_WINDOW,
        ],
        true,
      );
      if (result.records.length === 0) {
        // Taken meanwhile, or older than the open window.
        throw new ConflictException('Ride is no longer available');
      }
      return result.records[0];
    } catch (error) {
      if (isActiveRideClash(error)) {
        throw new ConflictException('You already have an active ride');
      }
      throw error;
    }
  }

  /**
   * Stores the driver's straight-line pickup ETA on each waiting seat, from their last known
   * location (S13): a later cancel is free if the ETA has grown by 5 minutes or more. Nothing is
   * stored when the driver has sent no location: then that rule does not apply.
   */
  private async storeAcceptedEta(
    runner: QueryRunner,
    rideId: number,
    driver: { lastLat: number | null; lastLng: number | null },
  ): Promise<void> {
    const { lastLat, lastLng } = driver;
    if (typeof lastLat !== 'number' || typeof lastLng !== 'number') {
      return;
    }
    const seats: { id: number; pickupLat: string; pickupLng: string }[] = await runner.query(
      `SELECT id, pickup_lat AS "pickupLat", pickup_lng AS "pickupLng"
         FROM ride_passengers WHERE ride_id = $1 AND status = 'CONFIRMED'`,
      [rideId],
    );
    for (const seat of seats) {
      const eta = this.cancellationPolicy.pickupEtaSeconds(
        { lat: lastLat, lng: lastLng },
        { lat: Number(seat.pickupLat), lng: Number(seat.pickupLng) },
      );
      await runner.query('UPDATE ride_passengers SET accepted_eta_seconds = $2 WHERE id = $1', [seat.id, eta]);
    }
  }

  private async moveToArrived(
    runner: QueryRunner,
    ride: LockedRide,
  ): Promise<string> {
    if (ride.status !== 'ACCEPTED') {
      return ride.status;
    }
    await runner.query(MOVE_TO_ARRIVED_SQL, [ride.id, ride.version]);
    return 'ARRIVED';
  }

  private async startRide(
    runner: QueryRunner,
    ride: LockedRide,
  ): Promise<string> {
    if (ride.status !== 'ARRIVED') {
      return ride.status;
    }
    await runner.query(START_RIDE_SQL, [ride.id, ride.version]);
    return 'IN_PROGRESS';
  }

  private async dropPassenger(
    runner: QueryRunner,
    passengerId: number,
  ): Promise<DroppedPassenger> {
    const result: QueryResult<DroppedPassenger> = await runner.query(
      DROP_OFF_SQL,
      [passengerId],
      true,
    );
    if (result.records.length === 0) {
      throw new ConflictException('This passenger is not on board');
    }
    return result.records[0];
  }

  /**
   * Pays the driver for a jam in the drop-off transaction: per_min x the minutes beyond 1.5x the
   * predicted trip time (measured to the arrival at the drop-off point), at most half of this passenger's commission. Posted once per passenger
   * (business key jam:<passengerId>), so a retry can't pay twice. Returns the paisa paid.
   */
  private async payJamProtection(
    tx: Tx,
    driverId: number,
    rideId: number,
    dropped: DroppedPassenger,
    commissionBps: number,
  ): Promise<number> {
    // The trip ends when the driver was at the drop-off point (breadcrumbs), not when they pressed
    // the button: both timestamps of the button are the driver's. No such breadcrumb: no payment.
    const dropoff = { lat: Number(dropped.dropLat), lng: Number(dropped.dropLng) };
    const crumbs = await tx.rows<Breadcrumb>(NEAR_DROPOFF_BREADCRUMBS_SQL, [
      rideId,
      dropped.pickedUpAt,
      dropped.droppedAt,
      dropoff.lat,
      dropoff.lng,
    ]);
    const reachedAt = reachedDropoffAt(crumbs, dropoff, dropped.pickedUpAt, dropped.droppedAt);
    if (reachedAt === null) {
      return 0;
    }
    const actualMinutes =
      (reachedAt.getTime() - new Date(dropped.pickedUpAt).getTime()) / 60_000;
    const amountPaisa = jamProtectionPaisa({
      predictedMinutes: dropped.pricingSnapshot?.predictedMinutes,
      perMinPaisa: dropped.pricingSnapshot?.perMinPaisa,
      actualMinutes,
      commissionPaisa: commissionOf(Number(dropped.farePaisa), commissionBps),
    });
    if (amountPaisa <= 0) {
      return 0;
    }
    const posted = await this.ledger.post(tx, {
      kind: TransferKind.JAM_PROTECTION,
      businessKey: `jam:${dropped.passengerId}`,
      ridePassengerId: dropped.passengerId,
      createdBy: driverId,
      memo: `Jam protection: trip took ${actualMinutes.toFixed(1)} min, predicted ${String(dropped.pricingSnapshot?.predictedMinutes)}`,
      lines: jamProtection(driverId, amountPaisa),
    });
    return posted.created ? amountPaisa : 0;
  }

  private async finishDropOff(
    runner: QueryRunner,
    ride: LockedRide,
    seats: number,
  ): Promise<RideAfterSeatClosed> {
    const rows: { live: number }[] = await runner.query(
      COUNT_LIVE_PASSENGERS_SQL,
      [ride.id],
    );
    const isLastPassenger = rows[0].live === 0;
    const result: QueryResult<RideAfterSeatClosed> = await runner.query(
      FINISH_DROP_OFF_SQL,
      [ride.id, ride.version, seats, isLastPassenger],
      true,
    );
    if (result.records.length === 0) {
      throw new ConflictException('This ride is not in progress');
    }
    return result.records[0];
  }
}

function isActiveRideClash(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const driverError = error.driverError as { constraint?: string };
  return driverError.constraint === ACTIVE_RIDE_INDEX;
}
