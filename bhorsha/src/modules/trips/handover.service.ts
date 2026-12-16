import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, QueryFailedError } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import { assertNotSuspended } from '../../common/suspension.js';
import { inTransaction, type Tx } from '../../common/transaction.js';
import { DispatchService } from '../dispatch/dispatch.service.js';
import { DriversService } from '../fleet/drivers.service.js';
import { DriverAvailability } from '../fleet/entities/driver-profile.entity.js';
import type { VehicleType } from '../fleet/vehicle-type.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { LocationService } from '../realtime/location.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { commissionBpsOf } from './driver-rides.service.js';
import { type HandoverRow, type HandoverView, maySeeHandover, toHandoverView } from './handover-views.js';
import { fareLegs, HANDOVER_MINUTES, type LegForSplit, proRatedFarePaisa, stretches } from './ride-legs.js';
import { LEGS_SQL, type LegRow, legsOf } from './ride-legs.queries.js';
import { SeatRefundService } from './seat-refund.service.js';
import { straightLineMeters, type Point } from './trip-views.js';

/** How often the job looks for handovers that ran out. */
const TICK_MS = 15_000;
const BATCH = 20;
/** How many open handovers near a driver are checked for GET /handovers/open. */
const OPEN_LIST_LIMIT = 10;
/**
 * Breakdowns this close to the driver (in degrees, about 11 km) are checked for GET /handovers/open:
 * wider than any dispatch radius, as the dispatch search decides who may take one.
 */
const NEAR_BOX_DEGREES = 0.1;
const ACTIVE_RIDE_INDEX = 'uq_rides_one_active_per_driver';

interface LockedRide {
  id: number;
  status: string;
  vehicleType: VehicleType;
  driverId: number | null;
  vehicleId: number | null;
  version: number;
  /** Seats the ride's passengers hold now (seats_total - seats_free): all of them move together. */
  seatsTaken: number;
  acceptedAt: Date | null;
}

const LOCK_RIDE_SQL = `
SELECT id, status, vehicle_type AS "vehicleType", driver_id AS "driverId", vehicle_id AS "vehicleId",
       version, seats_total - seats_free AS "seatsTaken", accepted_at AS "acceptedAt"
  FROM rides
 WHERE id = $1
   FOR UPDATE`;

const ON_BOARD_SQL = `SELECT count(*)::int AS n FROM ride_passengers WHERE ride_id = $1 AND status = 'PICKED_UP'`;

/** Ends the leg being driven (a ride that was handed over before). */
const END_OPEN_LEG_SQL = `
UPDATE ride_legs
   SET broke_down_at = now(), breakdown_lat = $2, breakdown_lng = $3, breakdown_note = $4
 WHERE ride_id = $1 AND broke_down_at IS NULL
RETURNING leg_no`;

/** The first breakdown of a ride: its one driver so far becomes leg 1, from the accept. */
const FIRST_LEG_SQL = `
INSERT INTO ride_legs (ride_id, leg_no, driver_id, vehicle_id, started_at,
                       broke_down_at, breakdown_lat, breakdown_lng, breakdown_note)
VALUES ($1, 1, $2, $3, $4, now(), $5, $6, $7)
RETURNING leg_no`;

const TO_AWAITING_SQL = `
UPDATE rides SET status = 'AWAITING_HANDOVER'
 WHERE id = $1 AND status = 'IN_PROGRESS' AND version = $2
RETURNING id`;

/** The handover filter on top of dispatch's: a vehicle with a seat for every passenger of the ride. */
const ROOMY_ENOUGH_SQL = `
SELECT DISTINCT driver_id AS "driverId"
  FROM vehicles
 WHERE driver_id = ANY ($1::int[]) AND type = $2 AND deleted_at IS NULL AND seats >= $3`;

const VEHICLE_FOR_SQL = `
SELECT id, seats FROM vehicles
 WHERE driver_id = $1 AND type = $2 AND deleted_at IS NULL AND seats >= $3
 ORDER BY seats, id
 LIMIT 1
   FOR SHARE`;

/** Ride first, then driver: always this order (README §11). */
const LOCK_DRIVER_SQL = `SELECT user_id FROM driver_profiles WHERE user_id = $1 FOR UPDATE`;

/** A smaller vehicle shrinks the free seats: the ride never offers more seats than it has. */
const TAKE_OVER_SQL = `
UPDATE rides
   SET status = 'IN_PROGRESS', driver_id = $2, vehicle_id = $3,
       seats_total = LEAST(seats_total, $5), seats_free = LEAST(seats_total, $5) - (seats_total - seats_free)
 WHERE id = $1 AND status = 'AWAITING_HANDOVER' AND version = $4
RETURNING id`;

const NEXT_LEG_SQL = `
INSERT INTO ride_legs (ride_id, leg_no, driver_id, vehicle_id, started_at)
VALUES ($1, $2, $3, $4, now())`;

/** Open handovers of a vehicle type the driver has, roomy enough, near them. */
const OPEN_NEAR_SQL = `
SELECT r.id AS ride_id, r.vehicle_type, l.breakdown_lat::float8 AS lat, l.breakdown_lng::float8 AS lng,
       l.driver_id AS from_driver_id
  FROM rides r
  JOIN ride_legs l ON l.ride_id = r.id AND l.broke_down_at IS NOT NULL
 WHERE r.status = 'AWAITING_HANDOVER'
   AND l.leg_no = (SELECT max(x.leg_no) FROM ride_legs x WHERE x.ride_id = r.id)
   AND l.broke_down_at > now() - make_interval(mins => $2)
   AND EXISTS (SELECT 1 FROM vehicles v
                WHERE v.driver_id = $1 AND v.type = r.vehicle_type AND v.deleted_at IS NULL
                  AND v.seats >= r.seats_total - r.seats_free)
   AND l.breakdown_lat BETWEEN $3::float8 - $5::float8 AND $3::float8 + $5::float8
   AND l.breakdown_lng BETWEEN $4::float8 - $5::float8 AND $4::float8 + $5::float8
 ORDER BY l.broke_down_at
 LIMIT $6`;

const OVERDUE = `r.status = 'AWAITING_HANDOVER'
   AND (SELECT max(l.broke_down_at) FROM ride_legs l WHERE l.ride_id = r.id) <= now() - make_interval(mins => $1)`;

/** Handovers nobody took within the window. */
const DUE_SQL = `SELECT r.id FROM rides r WHERE ${OVERDUE} ORDER BY r.id LIMIT $2`;

/** One of them, locked, if it is still due. SKIP LOCKED: a take-over running now wins. */
const LOCK_DUE_SQL = `SELECT r.id FROM rides r WHERE ${OVERDUE} AND r.id = $2 FOR UPDATE OF r SKIP LOCKED`;

const SEATS_SQL = `
SELECT id, rider_id AS "riderId", status, locked_fare_paisa AS "farePaisa", pricing_snapshot AS "pricingSnapshot",
       pickup_lat::float8 AS "pickupLat", pickup_lng::float8 AS "pickupLng",
       drop_lat::float8 AS "dropLat", drop_lng::float8 AS "dropLng", picked_up_at AS "pickedUpAt"
  FROM ride_passengers
 WHERE ride_id = $1 AND status IN ('CONFIRMED', 'PICKED_UP')
 ORDER BY id
   FOR UPDATE`;

/** Dropped where the vehicle broke down, at the fare for what they rode (FR-HO-4). */
const DROP_AT_BREAKDOWN_SQL = `
UPDATE ride_passengers
   SET status = 'DROPPED', dropped_at = now(), locked_fare_paisa = $2,
       pricing_snapshot = pricing_snapshot || $3::jsonb
 WHERE id = $1 AND status = 'PICKED_UP'`;

const CANCEL_WAITING_SQL = `
UPDATE ride_passengers SET status = 'CANCELLED', cancelled_at = now()
 WHERE id = $1 AND status = 'CONFIRMED'`;

const FAIL_RIDE_SQL = `
UPDATE rides SET status = 'CANCELLED', cancel_reason = 'HANDOVER_FAILED', cancelled_at = now()
 WHERE id = $1 AND status = 'AWAITING_HANDOVER'`;

const HANDOVER_SQL = `
SELECT r.id AS ride_id, r.status, r.vehicle_type, r.driver_id, r.cancel_reason,
       ARRAY(SELECT p.rider_id FROM ride_passengers p WHERE p.ride_id = r.id) AS rider_ids
  FROM rides r
 WHERE r.id = $1`;

export interface FailedHandover {
  rideId: number;
  /** Waiting seats cancelled: their bKash payment goes back. */
  refunds: number[];
  /** Seats dropped at the breakdown whose bKash payment was above the pro-rated fare. */
  overpaid: number[];
}

interface SeatRow {
  id: number;
  riderId: number;
  status: 'CONFIRMED' | 'PICKED_UP';
  farePaisa: string;
  pricingSnapshot: Record<string, unknown>;
  pickupLat: number;
  pickupLng: number;
  dropLat: number;
  dropLng: number;
  pickedUpAt: Date | null;
}

export interface BreakdownInput {
  lat: number;
  lng: number;
  note?: string;
}

export interface OpenHandover {
  ride_id: number;
  vehicle_type: string;
  breakdown: Point;
  distance_m: number;
}

/**
 * Breakdown handover (R13, FR-HO-1..5, README §11). The driver reports a breakdown: the ride waits
 * (AWAITING_HANDOVER) and the drivers dispatch would offer a ride at that point are told. The first
 * one to accept continues the trip at the same fares, with every passenger (exactly one wins: the
 * ride row is locked, then the driver's). Nobody within 10 minutes: the ride ends (HANDOVER_FAILED)
 * and each passenger on board pays only for what they rode.
 */
@Injectable()
export class HandoverService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Handover');
  private readonly job = new IntervalJob('HandoverTimeout', TICK_MS, () => this.tick());
  private readonly jobEnabled: boolean;

  constructor(
    private readonly dataSource: DataSource,
    private readonly driversService: DriversService,
    private readonly dispatch: DispatchService,
    private readonly ledger: LedgerService,
    private readonly seatRefunds: SeatRefundService,
    private readonly realtime: RealtimeService,
    private readonly locations: LocationService,
    config: ConfigService,
  ) {
    this.jobEnabled = config.get<string>('HANDOVER_TIMEOUT_ENABLED', 'true') !== 'false';
  }

  onModuleInit(): void {
    if (this.jobEnabled) {
      this.job.start();
    }
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  /** The driver's vehicle broke down: the ride waits for another driver (FR-HO-1). */
  async reportBreakdown(userId: number, rideId: number, input: BreakdownInput): Promise<HandoverView> {
    await this.driversService.findMe(userId);
    const point = { lat: input.lat, lng: input.lng };
    const told = await inTransaction(this.dataSource, async (tx) => {
      const ride = await this.lockRide(tx, rideId);
      if (ride.driverId !== userId) {
        throw new ForbiddenException('This ride belongs to another driver');
      }
      if (ride.status !== 'IN_PROGRESS') {
        throw new ConflictException('Only a ride in progress can be handed over');
      }
      const onBoard = await tx.one<{ n: number }>(ON_BOARD_SQL, [rideId]);
      if (!onBoard?.n) {
        throw new ConflictException('Nobody is on board: cancel the ride instead');
      }
      await this.endLeg(tx, ride, point, input.note ?? null);
      if (!(await tx.one(TO_AWAITING_SQL, [rideId, ride.version]))) {
        throw new ConflictException('The ride changed meanwhile: try again');
      }
      return this.driversToTell(tx, ride, point, [userId]);
    });
    void this.realtime.rideChanged(rideId);
    const view = await this.viewOf(rideId);
    for (const driverId of told) {
      this.realtime.handoverToDriver(driverId, { rideId, breakdown: point, deadline: view.deadline });
    }
    return { ...view, drivers_told: told.length };
  }

  /** Another driver takes the ride over (FR-HO-2): exactly one wins, at the same fares. */
  async takeOver(userId: number, rideId: number): Promise<HandoverView> {
    const profile = await this.driversService.findMe(userId);
    if (profile.status !== DriverAvailability.ONLINE) {
      throw new ForbiddenException('Go online to take over a ride');
    }
    assertNotSuspended(profile.user);
    await inTransaction(this.dataSource, async (tx) => {
      const ride = await this.lockRide(tx, rideId);
      if (ride.status !== 'AWAITING_HANDOVER') {
        throw new ConflictException('This ride is not waiting for a handover');
      }
      const legs = await tx.rows<LegRow>(LEGS_SQL, [rideId]);
      const last = legs[legs.length - 1];
      if (!last?.broke_down_at) {
        throw new ConflictException('This ride is not waiting for a handover');
      }
      if (Number(last.driver_id) === userId) {
        throw new ConflictException('You reported this breakdown: another driver must take over');
      }
      await tx.rows(LOCK_DRIVER_SQL, [userId]);
      await this.checkCandidate(tx, ride, userId, { lat: Number(last.breakdown_lat), lng: Number(last.breakdown_lng) });
      // FR-HO-5: every passenger moves with the ride, so the vehicle needs a seat for each of them.
      const vehicle = await tx.one<{ id: number; seats: number }>(VEHICLE_FOR_SQL, [userId, ride.vehicleType, ride.seatsTaken]);
      if (!vehicle) {
        throw new ConflictException(`You need an active ${ride.vehicleType} with ${ride.seatsTaken} seats for this ride`);
      }
      await this.moveRide(tx, ride, userId, vehicle, Number(last.leg_no) + 1);
    });
    void this.realtime.rideChanged(rideId);
    return this.viewOf(rideId);
  }

  /** Open handovers this driver may take, nearest first. */
  async openNear(userId: number): Promise<OpenHandover[]> {
    const profile = await this.driversService.findMe(userId);
    if (profile.status !== DriverAvailability.ONLINE) {
      throw new ForbiddenException('Go online to see handovers');
    }
    const me = await this.locations.stateOf(userId);
    if (!me) {
      return [];
    }
    const rows: Array<{ ride_id: number; vehicle_type: VehicleType; lat: number; lng: number; from_driver_id: number }> =
      await this.dataSource.query(OPEN_NEAR_SQL, [userId, HANDOVER_MINUTES, me.lat, me.lng, NEAR_BOX_DEGREES, OPEN_LIST_LIMIT]);
    const open: OpenHandover[] = [];
    for (const row of rows) {
      const breakdown = { lat: Number(row.lat), lng: Number(row.lng) };
      const mine = await inTransaction(this.dataSource, async (tx) => {
        const { candidates } = await this.dispatch.findCandidatesNear(tx, row.vehicle_type, breakdown, [row.from_driver_id]);
        return candidates.some((c) => c.driverId === userId);
      });
      if (mine) {
        const distance_m = Math.round(straightLineMeters({ lat: me.lat, lng: me.lng }, breakdown));
        open.push({ ride_id: row.ride_id, vehicle_type: row.vehicle_type, breakdown, distance_m });
      }
    }
    return open.sort((a, b) => a.distance_m - b.distance_m);
  }

  /** The ride's handover: its legs and where it stands. For its riders, its drivers and staff. */
  async forRide(viewer: AuthUser, rideId: number): Promise<HandoverView> {
    return this.viewOf(rideId, viewer);
  }

  /** One run of the job: ends every handover that ran out, each in its own transaction. Returns how many. */
  async tick(): Promise<number> {
    const due: Array<{ id: number }> = await this.dataSource.query(DUE_SQL, [HANDOVER_MINUTES, BATCH]);
    let ended = 0;
    for (const { id } of due) {
      try {
        const done = await this.failIfDue(id);
        if (done) {
          ended += 1;
          this.afterFailure(done);
        }
      } catch (error) {
        this.logger.warn(`Ride ${id}: handover not ended: ${(error as Error).message}`);
      }
    }
    return ended;
  }

  /** Ends the ride's handover if it is still due and nobody holds the ride. Null otherwise. */
  async failIfDue(rideId: number): Promise<FailedHandover | null> {
    return inTransaction(this.dataSource, async (tx) => {
      if (!(await tx.one(LOCK_DUE_SQL, [HANDOVER_MINUTES, rideId]))) {
        return null;
      }
      return this.failHandover(tx, rideId);
    });
  }

  /**
   * FR-HO-4, in the job's transaction with the ride locked: each passenger on board is dropped at
   * the breakdown and pays for the share of the trip they rode, split across the drivers who drove
   * them; a passenger still waiting is cancelled without a fee. The ride ends as HANDOVER_FAILED.
   */
  async failHandover(tx: Tx, rideId: number): Promise<FailedHandover> {
    const legs = await legsOf(tx, rideId);
    const end = legs[legs.length - 1]?.breakdown;
    if (!end) {
      throw new Error(`Ride ${rideId} waits for a handover but has no breakdown`);
    }
    const refunds: number[] = [];
    const overpaid: number[] = [];
    for (const seat of await tx.rows<SeatRow>(SEATS_SQL, [rideId])) {
      if (seat.status === 'CONFIRMED') {
        await tx.rows(CANCEL_WAITING_SQL, [seat.id]);
        refunds.push(seat.id);
        continue;
      }
      if (await this.settleAtBreakdown(tx, seat, legs, end)) {
        overpaid.push(seat.id);
      }
    }
    await tx.rows(FAIL_RIDE_SQL, [rideId]);
    return { rideId, refunds, overpaid };
  }

  // ---------------------------------------------------------------- helpers

  private async lockRide(tx: Tx, rideId: number): Promise<LockedRide> {
    const ride = await tx.one<LockedRide>(LOCK_RIDE_SQL, [rideId]);
    if (!ride) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    return ride;
  }

  /** Ends the leg being driven at the breakdown, or records the ride's one driver as leg 1. */
  private async endLeg(tx: Tx, ride: LockedRide, point: Point, note: string | null): Promise<void> {
    const ended = await tx.one(END_OPEN_LEG_SQL, [ride.id, point.lat, point.lng, note]);
    if (!ended) {
      await tx.rows(FIRST_LEG_SQL, [ride.id, ride.driverId, ride.vehicleId, ride.acceptedAt, point.lat, point.lng, note]);
    }
  }

  /** The drivers dispatch would offer a ride at the breakdown, keeping those with a vehicle big enough. */
  private async driversToTell(tx: Tx, ride: LockedRide, point: Point, excluded: number[]): Promise<number[]> {
    const { candidates } = await this.dispatch.findCandidatesNear(tx, ride.vehicleType, point, excluded);
    if (candidates.length === 0) {
      return [];
    }
    const roomy = await tx.rows<{ driverId: number }>(ROOMY_ENOUGH_SQL, [
      candidates.map((c) => c.driverId),
      ride.vehicleType,
      ride.seatsTaken,
    ]);
    const ok = new Set(roomy.map((r) => Number(r.driverId)));
    return candidates.map((c) => c.driverId).filter((id) => ok.has(id));
  }

  /** Only a driver dispatch would offer a ride at the breakdown point may take it (FR-HO-1). */
  private async checkCandidate(tx: Tx, ride: LockedRide, userId: number, point: Point): Promise<void> {
    const { candidates } = await this.dispatch.findCandidatesNear(tx, ride.vehicleType, point, [ride.driverId ?? 0]);
    if (!candidates.some((c) => c.driverId === userId)) {
      throw new ConflictException(
        'You cannot take this ride over: be online near the breakdown, free, in good standing and below the dues limit',
      );
    }
  }

  private async moveRide(
    tx: Tx,
    ride: LockedRide,
    userId: number,
    vehicle: { id: number; seats: number },
    legNo: number,
  ): Promise<void> {
    try {
      if (!(await tx.one(TAKE_OVER_SQL, [ride.id, userId, vehicle.id, ride.version, vehicle.seats]))) {
        throw new ConflictException('This ride is not waiting for a handover');
      }
    } catch (error) {
      if (error instanceof QueryFailedError && (error.driverError as { constraint?: string }).constraint === ACTIVE_RIDE_INDEX) {
        throw new ConflictException('You already have an active ride');
      }
      throw error;
    }
    await tx.rows(NEXT_LEG_SQL, [ride.id, legNo, userId, vehicle.id]);
  }

  /** Drops one passenger at the breakdown and settles the pro-rated fare. True when bKash paid above it. */
  private async settleAtBreakdown(tx: Tx, seat: SeatRow, legs: LegForSplit[], end: Point): Promise<boolean> {
    const split = { pickup: { lat: seat.pickupLat, lng: seat.pickupLng }, pickedUpAt: seat.pickedUpAt! };
    const rode = stretches(split, legs, end);
    const riddenM = rode.reduce((sum, s) => sum + s.metres, 0);
    const leftM = Math.round(straightLineMeters(end, { lat: seat.dropLat, lng: seat.dropLng }));
    const lockedFare = Number(seat.farePaisa);
    const fare = proRatedFarePaisa(lockedFare, riddenM, leftM);
    const handover = { handoverFailed: { lockedFarePaisa: lockedFare, riddenM, leftM, farePaisa: fare } };
    await tx.rows(DROP_AT_BREAKDOWN_SQL, [seat.id, fare, JSON.stringify(handover)]);
    const settlement = await this.ledger.settleFare(tx, {
      passengerId: seat.id,
      riderId: seat.riderId,
      farePaisa: fare,
      commissionBps: commissionBpsOf(seat.pricingSnapshot, this.ledger.defaultCommissionBps),
      legs: fareLegs(split, legs, end, legs[legs.length - 1].driverId),
    });
    return settlement.overpaidPaisa > 0;
  }

  private afterFailure(done: FailedHandover): void {
    this.logger.log(`Ride ${done.rideId}: nobody took over within ${HANDOVER_MINUTES} minutes (HANDOVER_FAILED)`);
    void this.realtime.rideChanged(done.rideId);
    if (done.refunds.length > 0) {
      this.seatRefunds.refundSoon(done.refunds, 'CANCELLED');
    }
    if (done.overpaid.length > 0) {
      this.seatRefunds.refundSoon(done.overpaid, 'OVERPAID');
    }
  }

  private async viewOf(rideId: number, viewer?: AuthUser): Promise<HandoverView> {
    const [ride]: HandoverRow[] = await this.dataSource.query(HANDOVER_SQL, [rideId]);
    if (!ride) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    const legs: LegRow[] = await this.dataSource.query(LEGS_SQL, [rideId]);
    if (viewer && !maySeeHandover(viewer, ride, legs)) {
      throw new ForbiddenException('Only the riders and drivers of this ride can see its handover');
    }
    return toHandoverView(ride, legs);
  }
}
