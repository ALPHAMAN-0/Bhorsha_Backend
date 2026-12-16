import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import { inTransaction, type Tx } from '../../common/transaction.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { LocationService } from '../realtime/location.service.js';
import type { NearbyDriver } from '../realtime/location-store.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { headsHome } from '../fleet/heading-home.js';
import type { VehicleType } from '../fleet/vehicle-type.js';
import type { GeoPoint } from '../flood/geometry.js';
import { type Candidate, searchCandidates, toCandidate } from './candidates.js';
import { DispatchSettings } from './dispatch-settings.js';
import { type AttemptState, nextStep } from './dispatch-plan.js';
import { type OfferRow, type OfferView, toOfferView } from './offer-view.js';

/** The job looks for rides whose offer closed this often. */
export const DISPATCH_TICK_MS = 1000;
/** Rides one job run advances at most (the rest wait for the next beat). */
const TICK_BATCH = 25;

export type DispatchStatus = 'NONE' | 'SEARCHING' | 'ASSIGNED' | 'NO_DRIVERS' | 'CANCELLED';
export type WithdrawReason = 'EXPIRED' | 'TAKEN' | 'CANCELLED' | 'NO_DRIVERS';

/** A closed offer the driver must hear about (a hint event). */
export interface Withdrawn {
  driverId: number;
  offerId: number;
  rideId: number;
  reason: WithdrawReason;
}

/** What a step did, to be sent after its transaction commits. */
export interface Effects {
  offered: number[];
  withdrawn: Withdrawn[];
  rideChanged: boolean;
}

/** Where the booking starts and ends: what "heading home" (R8) is checked against. */
export interface Trip {
  pickup: GeoPoint;
  drop: GeoPoint;
}

interface EligibleRow {
  driverId: number;
  idleSince: Date;
  rating: number | null;
  reserved: boolean;
  /** Set while the driver's "heading home" filter is on (R8). */
  homeLat?: string | null;
  homeLng?: string | null;
}

const noEffects = (): Effects => ({ offered: [], withdrawn: [], rideChanged: false });

export interface LockedRide {
  id: number;
  status: string;
  vehicleType: VehicleType;
  dispatchStatus: DispatchStatus;
  round: number;
  ageSeconds: number;
}

const LOCK_RIDE_SQL = `
SELECT id, status, vehicle_type AS "vehicleType", dispatch_status AS "dispatchStatus",
       dispatch_round AS round,
       COALESCE(extract(epoch FROM now() - dispatch_started_at), 0)::float8 AS "ageSeconds"
  FROM rides
 WHERE id = $1
   FOR UPDATE`;

/** The next ride whose search needs a step: no open offer is left. SKIP LOCKED: another instance takes the others. */
const CLAIM_RIDE_SQL = `
SELECT r.id, r.status, r.vehicle_type AS "vehicleType", r.dispatch_status AS "dispatchStatus",
       r.dispatch_round AS round,
       COALESCE(extract(epoch FROM now() - r.dispatch_started_at), 0)::float8 AS "ageSeconds"
  FROM rides r
 WHERE r.dispatch_status = 'SEARCHING' AND r.status = 'REQUESTED'
   AND r.id <> ALL ($1::int[])
   AND NOT EXISTS (SELECT 1 FROM dispatch_attempts a
                    WHERE a.ride_id = r.id AND a.status = 'OFFERED' AND a.expires_at > clock_timestamp())
 ORDER BY r.dispatch_priority DESC, r.dispatch_started_at
 LIMIT 1
   FOR UPDATE OF r SKIP LOCKED`;

/** The booking's own seat: where the rider is picked up, and where they go (for "heading home", R8). */
const BOOKING_PICKUP_SQL = `
SELECT pickup_lat AS lat, pickup_lng AS lng, drop_lat AS "dropLat", drop_lng AS "dropLng"
  FROM ride_passengers
 WHERE ride_id = $1 AND join_request_id IS NULL
 ORDER BY id
 LIMIT 1`;

const ROUND_ATTEMPTS_SQL = `
SELECT driver_id AS "driverId", mode, status, (status = 'OFFERED' AND expires_at > clock_timestamp()) AS open
  FROM dispatch_attempts
 WHERE ride_id = $1 AND round = $2
 ORDER BY sequence`;

/** Drivers never offered this ride again: the one who accepted it and then cancelled. */
const ACCEPTED_BEFORE_SQL = `
SELECT DISTINCT driver_id AS "driverId" FROM dispatch_attempts WHERE ride_id = $1 AND status = 'ACCEPTED'`;

const EXPIRE_DUE_SQL = `
UPDATE dispatch_attempts SET status = 'EXPIRED'
 WHERE ride_id = $1 AND status = 'OFFERED' AND expires_at <= clock_timestamp()
RETURNING id AS "offerId", driver_id AS "driverId", ride_id AS "rideId"`;

/** An offer that ran out but was not marked yet must not block the driver's next one. */
const EXPIRE_DRIVERS_DUE_SQL = `
UPDATE dispatch_attempts SET status = 'EXPIRED'
 WHERE driver_id = ANY ($1::int[]) AND status = 'OFFERED' AND expires_at <= clock_timestamp()`;

const INSERT_ATTEMPT_SQL = `
INSERT INTO dispatch_attempts (ride_id, driver_id, round, sequence, mode, distance_m, eta_seconds, expires_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp() + make_interval(secs => $8))
ON CONFLICT (driver_id) WHERE status = 'OFFERED' DO NOTHING
RETURNING id`;

const WITHDRAW_OPEN_SQL = `
UPDATE dispatch_attempts SET status = 'WITHDRAWN', responded_at = now()
 WHERE ride_id = $1 AND status = 'OFFERED' AND ($2::int IS NULL OR driver_id <> $2)
RETURNING id AS "offerId", driver_id AS "driverId", ride_id AS "rideId"`;

const FINISH_SQL = `
UPDATE rides SET dispatch_status = $2, dispatch_finished_at = now()
 WHERE id = $1 AND dispatch_status IN ('SEARCHING', 'NO_DRIVERS')`;

/**
 * Drivers near the pickup who may take the ride: verified, ONLINE, in good standing, owning a
 * vehicle of the type, with no active ride, and not excluded. A driver holding an open offer is returned flagged `reserved`:
 * not offerable now, but free again within seconds. homeLat/homeLng are set while the driver's
 * "heading home" filter is on (R8); eligible() then keeps them only for a ride towards home.
 */
const ELIGIBLE_SQL = `
SELECT dp.user_id AS "driverId",
       COALESCE((SELECT COALESCE(r.completed_at, r.cancelled_at)
                   FROM rides r
                  WHERE r.driver_id = dp.user_id AND r.status IN ('COMPLETED', 'CANCELLED')
                  ORDER BY r.id DESC LIMIT 1), dp.created_at) AS "idleSince",
       (SELECT round(avg(rt.stars), 2)::float8 FROM ratings rt WHERE rt.to_user_id = dp.user_id) AS rating,
       EXISTS (SELECT 1 FROM dispatch_attempts a
                WHERE a.driver_id = dp.user_id AND a.status = 'OFFERED' AND a.expires_at > clock_timestamp()) AS reserved,
       hh.dest_lat AS "homeLat", hh.dest_lng AS "homeLng"
  FROM driver_profiles dp
  JOIN users u ON u.id = dp.user_id
  LEFT JOIN heading_home_sessions hh
    ON hh.driver_id = dp.user_id AND hh.ended_at IS NULL AND hh.expires_at > clock_timestamp()
 WHERE dp.user_id = ANY ($1::int[])
   AND dp.verification = 'VERIFIED' AND dp.status = 'ONLINE'
   AND u.is_active AND (u.suspended_until IS NULL OR u.suspended_until <= now())
   AND EXISTS (SELECT 1 FROM vehicles v
                WHERE v.driver_id = dp.user_id AND v.type = $2 AND v.deleted_at IS NULL)
   AND NOT EXISTS (SELECT 1 FROM rides r
                    WHERE r.driver_id = dp.user_id
                      AND r.status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS', 'AWAITING_HANDOVER'))
   AND dp.user_id <> ALL ($3::int[])`;

const OFFER_SELECT = `
SELECT a.id AS "offerId", a.ride_id AS "rideId", a.driver_id AS "driverId", a.round, a.sequence, a.mode,
       r.dispatch_priority AS priority, a.expires_at AS "expiresAt",
       GREATEST(0, extract(epoch FROM a.expires_at - clock_timestamp()))::float8 AS "secondsLeft",
       a.distance_m AS "pickupDistanceM", a.eta_seconds AS "etaSeconds",
       r.vehicle_type AS "vehicleType", r.is_shared AS "isShared", r.seats_free AS "seatsFree",
       p.drop_lat AS "dropLat", p.drop_lng AS "dropLng", p.distance_m AS "tripDistanceM",
       p.locked_fare_paisa AS "farePaisa", p.pricing_snapshot->>'predictedMinutes' AS "predictedMinutes"
  FROM dispatch_attempts a
  JOIN rides r ON r.id = a.ride_id
  JOIN LATERAL (SELECT * FROM ride_passengers s
                 WHERE s.ride_id = r.id AND s.join_request_id IS NULL
                 ORDER BY s.id LIMIT 1) p ON true`;

const OFFERS_BY_ID_SQL = `${OFFER_SELECT} WHERE a.id = ANY ($1::bigint[])`;
const OPEN_OFFERS_OF_SQL = `${OFFER_SELECT}
 WHERE a.driver_id = $1 AND a.status = 'OFFERED' AND a.expires_at > clock_timestamp()
 ORDER BY a.id`;

/** One row of the inspector: an offer with the driver's name. */
export const ATTEMPT_COLUMNS = `
a.id, a.ride_id AS "rideId", a.driver_id AS "driverId", u.full_name AS "driverName",
a.round, a.sequence, a.mode, a.status, a.distance_m AS "distanceM", a.eta_seconds AS "etaSeconds",
a.offered_at AS "offeredAt", a.expires_at AS "expiresAt", a.responded_at AS "respondedAt"`;

export interface StartOptions {
  /** A re-dispatch after a driver cancelled: served first, and the offers say so. */
  priority?: boolean;
}

/**
 * Dispatch (README §11, FR-MA-1/2): offers a booked ride to the nearest eligible drivers, one at
 * a time, then to a wave of drivers together; the first to accept wins. All state lives in
 * Postgres (dispatch_attempts and rides.dispatch_*), so a restart or a second API instance is
 * safe: a frequent job claims rides whose offer closed (FOR UPDATE SKIP LOCKED) and takes the
 * next step. Every transaction locks the ride row first, then its attempts, in that order.
 */
@Injectable()
export class DispatchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DispatchService.name);
  private readonly job: IntervalJob;

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(DispatchSettings) private readonly settings: DispatchSettings,
    @Inject(LocationService) private readonly locations: LocationService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {
    this.job = new IntervalJob('DispatchAdvance', DISPATCH_TICK_MS, () => this.tick());
  }

  onModuleInit(): void {
    if (this.enabled) {
      this.job.start();
    }
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  /** DISPATCH_ENABLED: off falls back to the pull model (drivers see open rides and accept any). */
  get enabled(): boolean {
    return this.settings.enabled;
  }

  // ------------------------------------------------------------ run control

  /**
   * Opens a new run of the ride (inside the transaction that books, retries or re-dispatches it).
   * The caller commits, then calls advanceSoon so the first offer goes out at once.
   */
  async startRun(tx: Tx, rideId: number, options: StartOptions = {}): Promise<number> {
    const row = await tx.one<{ round: number }>(
      `UPDATE rides
          SET dispatch_status = 'SEARCHING', dispatch_round = dispatch_round + 1,
              dispatch_priority = $2, dispatch_started_at = now(), dispatch_finished_at = NULL
        WHERE id = $1
        RETURNING dispatch_round AS round`,
      [rideId, options.priority ?? false],
    );
    return row!.round;
  }

  /**
   * The ride's search ends because the ride is cancelled or the rider left it: open offers are
   * withdrawn. Returns them so the caller can tell the drivers after its commit (notifyWithdrawn).
   */
  async closeRun(tx: Tx, rideId: number): Promise<Withdrawn[]> {
    const open = await tx.rows<Omit<Withdrawn, 'reason'>>(WITHDRAW_OPEN_SQL, [rideId, null]);
    await tx.rows(
      `UPDATE rides SET dispatch_status = 'CANCELLED', dispatch_finished_at = now()
        WHERE id = $1 AND dispatch_status IN ('SEARCHING', 'NO_DRIVERS')`,
      [rideId],
    );
    return open.map((offer) => ({ ...offer, reason: 'CANCELLED' as const }));
  }

  /** After a commit: tells drivers their offers closed (a hint; their next accept would 409 anyway). */
  notifyWithdrawn(withdrawn: Withdrawn[]): void {
    for (const offer of withdrawn) {
      this.realtime.offerWithdrawn(offer.driverId, { ...offer });
    }
  }

  /** Takes the next step of the ride's search now. Never throws: the job retries it. */
  async advanceSoon(rideId: number): Promise<void> {
    try {
      await this.advance(rideId);
    } catch (error) {
      this.logger.warn(`Dispatch of ride ${rideId} not advanced: ${(error as Error).message}`);
    }
  }

  async advance(rideId: number): Promise<void> {
    const effects = await inTransaction(this.dataSource, async (tx) => {
      const ride = await tx.one<LockedRide>(LOCK_RIDE_SQL, [rideId]);
      return ride ? this.advanceLocked(tx, ride) : noEffects();
    });
    await this.publish(rideId, effects);
  }

  /** The job: advances the rides whose offer closed, a few at a time, each in its own transaction. */
  async tick(): Promise<number> {
    const seen: number[] = [];
    for (let i = 0; i < TICK_BATCH; i++) {
      const done = await inTransaction(this.dataSource, async (tx) => {
        const ride = await tx.one<LockedRide>(CLAIM_RIDE_SQL, [seen]);
        return ride ? { ride, effects: await this.advanceLocked(tx, ride) } : null;
      });
      if (!done) {
        break;
      }
      seen.push(done.ride.id);
      await this.publish(done.ride.id, done.effects).catch((error: Error) =>
        this.logger.warn(`Dispatch events of ride ${done.ride.id} not sent: ${error.message}`),
      );
    }
    return seen.length;
  }

  /**
   * One step with the ride row locked: close the offers that ran out, then ask nextStep what is
   * next and make the offers or give up.
   */
  async advanceLocked(tx: Tx, ride: LockedRide): Promise<Effects> {
    const effects = noEffects();
    if (ride.status !== 'REQUESTED' || ride.dispatchStatus !== 'SEARCHING') {
      return effects;
    }
    const expired = await tx.rows<Omit<Withdrawn, 'reason'>>(EXPIRE_DUE_SQL, [ride.id]);
    effects.withdrawn.push(...expired.map((offer) => ({ ...offer, reason: 'EXPIRED' as const })));

    const attempts = await tx.rows<AttemptState>(ROUND_ATTEMPTS_SQL, [ride.id, ride.round]);
    const step = nextStep(attempts, this.settings);
    if (step.kind === 'WAIT') {
      return effects;
    }
    if (step.kind === 'GIVE_UP' || ride.ageSeconds > this.settings.maxRunSeconds) {
      return this.giveUp(tx, ride, effects);
    }

    const tried = new Set(attempts.map((a) => a.driverId));
    for (const { driverId } of await tx.rows<{ driverId: number }>(ACCEPTED_BEFORE_SQL, [ride.id])) {
      tried.add(driverId);
    }
    const { candidates, reservedInRange } = await this.findCandidates(tx, ride, [...tried]);
    if (candidates.length === 0) {
      // Suitable drivers in range who hold other offers right now are free again within seconds:
      // keep searching (the job comes back) until the run's time is up.
      if (reservedInRange > 0 && ride.ageSeconds <= this.settings.maxRunSeconds) {
        return effects;
      }
      return this.giveUp(tx, ride, effects);
    }
    await tx.rows(EXPIRE_DRIVERS_DUE_SQL, [candidates.map((c) => c.driverId)]);

    let sequence = attempts.length;
    let made = 0;
    for (const candidate of candidates) {
      if (made === step.count) {
        break;
      }
      const row = await tx.one<{ id: number }>(INSERT_ATTEMPT_SQL, [
        ride.id,
        candidate.driverId,
        ride.round,
        sequence + 1,
        step.mode,
        candidate.distanceM,
        candidate.etaSeconds,
        this.settings.offerSeconds,
      ]);
      if (row) {
        sequence += 1;
        made += 1;
        effects.offered.push(Number(row.id));
      }
    }
    // Nobody could be reserved (another ride took them first): stay SEARCHING; the job tries again.
    return effects;
  }

  private async giveUp(tx: Tx, ride: LockedRide, effects: Effects): Promise<Effects> {
    const open = await tx.rows<Omit<Withdrawn, 'reason'>>(WITHDRAW_OPEN_SQL, [ride.id, null]);
    effects.withdrawn.push(...open.map((offer) => ({ ...offer, reason: 'NO_DRIVERS' as const })));
    await tx.rows(FINISH_SQL, [ride.id, 'NO_DRIVERS']);
    effects.rideChanged = true;
    this.logger.log(`Ride ${ride.id}: no driver took it (round ${ride.round})`);
    return effects;
  }

  /** Sends the hints of a committed step. A failing socket never fails dispatch. */
  private async publish(rideId: number, effects: Effects): Promise<void> {
    this.notifyWithdrawn(effects.withdrawn);
    if (effects.offered.length > 0) {
      const rows: OfferRow[] = await this.dataSource.query(OFFERS_BY_ID_SQL, [effects.offered]);
      for (const row of rows) {
        this.realtime.offerToDriver(row.driverId, { ...toOfferView(row) });
      }
    }
    if (effects.rideChanged || effects.offered.length > 0) {
      void this.realtime.rideChanged(rideId);
    }
  }

  // ------------------------------------------------------------- candidates

  /** The eligible drivers for the ride, best first (see candidates.ts for the order). */
  async findCandidates(
    tx: Tx,
    ride: Pick<LockedRide, 'id' | 'vehicleType'>,
    excluded: number[],
  ): Promise<{ candidates: Candidate[]; reservedInRange: number }> {
    const pickup = await tx.one<{ lat: string; lng: string; dropLat?: string; dropLng?: string }>(BOOKING_PICKUP_SQL, [
      ride.id,
    ]);
    if (!pickup) {
      return { candidates: [], reservedInRange: 0 };
    }
    const lat = Number(pickup.lat);
    const lng = Number(pickup.lng);
    const trip: Trip | null =
      pickup.dropLat != null && pickup.dropLng != null
        ? { pickup: { lat, lng }, drop: { lat: Number(pickup.dropLat), lng: Number(pickup.dropLng) } }
        : null;
    return this.findCandidatesNear(tx, ride.vehicleType, { lat, lng }, excluded, trip);
  }

  /**
   * The eligible drivers near a point, best first: a booking's pickup, or where a ride broke down
   * (R13 handover, FR-HO-1: the same search and filters). `trip`, when given, keeps a driver heading
   * home only for a ride towards home.
   */
  async findCandidatesNear(
    tx: Tx,
    vehicleType: VehicleType,
    point: { lat: number; lng: number },
    excluded: number[],
    trip: Trip | null = null,
  ): Promise<{ candidates: Candidate[]; reservedInRange: number }> {
    let reservedInRange = 0; // of the widest search made
    const candidates = await searchCandidates(
      this.settings,
      (radiusKm, limit) => this.locations.nearbyDrivers(vehicleType, point.lat, point.lng, radiusKm, limit),
      async (nearby) => {
        const { candidates: found, reserved } = await this.eligible(tx, vehicleType, nearby, excluded, trip);
        reservedInRange = reserved;
        return found;
      },
    );
    return { candidates, reservedInRange };
  }

  private async eligible(
    tx: Tx,
    vehicleType: VehicleType,
    nearby: NearbyDriver[],
    excluded: number[],
    trip: Trip | null = null,
  ): Promise<{ candidates: Candidate[]; reserved: number }> {
    if (nearby.length === 0) {
      return { candidates: [], reserved: 0 };
    }
    const rows = await tx.rows<EligibleRow>(ELIGIBLE_SQL, [nearby.map((n) => n.driverId), vehicleType, excluded]);
    // R8: a driver heading home is offered only rides that take them towards home.
    const facts = rows.filter((f) => !trip || f.homeLat == null || f.homeLng == null ||
      headsHome(trip.pickup, trip.drop, { lat: Number(f.homeLat), lng: Number(f.homeLng) }));
    const byId = new Map(facts.map((f) => [f.driverId, f]));
    const reserved = facts.filter((f) => f.reserved).length;
    const found = nearby.flatMap((near) => {
      const fact = byId.get(near.driverId);
      return fact && !fact.reserved
        ? [toCandidate(near, { idleSince: new Date(fact.idleSince), rating: fact.rating }, this.settings.etaSpeedKmh)]
        : [];
    });
    // README §14: a driver above the dues limit may not work until they settle.
    // Checked one by one on the same transaction: a second pool connection per driver, while this
    // transaction holds one, can exhaust the pool and deadlock.
    const candidates: Candidate[] = [];
    for (const candidate of found) {
      if ((await this.ledger.driverPosition(candidate.driverId, tx)).canGoOnline) {
        candidates.push(candidate);
      }
    }
    return { candidates, reserved };
  }

  // ----------------------------------------------------------------- accept

  /**
   * Inside the accept transaction, with the ride row locked: the driver must hold an open offer.
   * Returns the offer's id.
   */
  async claimOffer(tx: Tx, rideId: number, driverId: number): Promise<number> {
    const offer = await tx.one<{ id: number }>(
      `SELECT id FROM dispatch_attempts
        WHERE ride_id = $1 AND driver_id = $2 AND status = 'OFFERED' AND expires_at > clock_timestamp()
          FOR UPDATE`,
      [rideId, driverId],
    );
    if (!offer) {
      throw new ConflictException('This ride is not offered to you (any more)');
    }
    return Number(offer.id);
  }

  /** The driver won: their offer is ACCEPTED, the other open offers of the ride are withdrawn. */
  async markAccepted(tx: Tx, rideId: number, driverId: number, offerId: number): Promise<Withdrawn[]> {
    await tx.rows(`UPDATE dispatch_attempts SET status = 'ACCEPTED', responded_at = now() WHERE id = $1`, [offerId]);
    const others = await tx.rows<Omit<Withdrawn, 'reason'>>(WITHDRAW_OPEN_SQL, [rideId, driverId]);
    await tx.rows(
      `UPDATE rides SET dispatch_status = 'ASSIGNED', dispatch_finished_at = now() WHERE id = $1`,
      [rideId],
    );
    return others.map((offer) => ({ ...offer, reason: 'TAKEN' as const }));
  }

  // --------------------------------------------------------- driver's side

  /** The offers this driver can answer right now (at most one: a driver is reserved by an open offer). */
  async myOffers(driverId: number): Promise<OfferView[]> {
    const rows: OfferRow[] = await this.dataSource.query(OPEN_OFFERS_OF_SQL, [driverId]);
    return rows.map(toOfferView);
  }

  /** The driver turns the offer down: the search moves on to the next driver at once. */
  async decline(driverId: number, offerId: number): Promise<{ offerId: number; rideId: number; status: 'DECLINED' }> {
    const [found]: { rideId: number; driverId: number }[] = await this.dataSource.query(
      'SELECT ride_id AS "rideId", driver_id AS "driverId" FROM dispatch_attempts WHERE id = $1',
      [offerId],
    );
    if (!found || found.driverId !== driverId) {
      throw new NotFoundException(`Offer ${offerId} not found`);
    }
    const effects = await inTransaction(this.dataSource, async (tx) => {
      const ride = (await tx.one<LockedRide>(LOCK_RIDE_SQL, [found.rideId]))!; // ride first, as everywhere
      const declined = await tx.one<{ id: number }>(
        `UPDATE dispatch_attempts SET status = 'DECLINED', responded_at = now()
          WHERE id = $1 AND status = 'OFFERED' AND expires_at > clock_timestamp()
          RETURNING id`,
        [offerId],
      );
      if (!declined) {
        throw new ConflictException('This offer is no longer open');
      }
      return this.advanceLocked(tx, ride);
    });
    await this.publish(found.rideId, effects);
    return { offerId, rideId: found.rideId, status: 'DECLINED' };
  }

  // ---------------------------------------------------------- rider's retry

  /** The rider asks again after "no drivers": a new run starts from the nearest driver. */
  async retry(riderId: number, rideId: number): Promise<{ rideId: number; dispatchStatus: DispatchStatus; round: number }> {
    if (!this.enabled) {
      throw new ConflictException('Dispatch is switched off: drivers pick up open rides themselves');
    }
    const round = await inTransaction(this.dataSource, async (tx) => {
      const ride = await tx.one<LockedRide>(LOCK_RIDE_SQL, [rideId]);
      if (!ride) {
        throw new NotFoundException(`Ride ${rideId} not found`);
      }
      const seat = await tx.one<{ riderId: number }>(
        `SELECT rider_id AS "riderId" FROM ride_passengers
          WHERE ride_id = $1 AND join_request_id IS NULL ORDER BY id LIMIT 1`,
        [rideId],
      );
      if (seat?.riderId !== riderId) {
        throw new ForbiddenException('Only the rider who booked this ride can ask again');
      }
      if (ride.status !== 'REQUESTED' || ride.dispatchStatus !== 'NO_DRIVERS') {
        throw new ConflictException('Only a ride that found no driver can be retried');
      }
      return this.startRun(tx, rideId);
    });
    await this.advanceSoon(rideId);
    return { rideId, dispatchStatus: 'SEARCHING', round };
  }

  // -------------------------------------------------------------- inspector

  async attempts(query: {
    rideId?: number;
    driverId?: number;
    status?: string;
    cursor?: number;
    limit: number;
  }) {
    const rows: { id: number }[] = await this.dataSource.query(
      `SELECT ${ATTEMPT_COLUMNS}
         FROM dispatch_attempts a JOIN users u ON u.id = a.driver_id
        WHERE ($1::int IS NULL OR a.ride_id = $1)
          AND ($2::int IS NULL OR a.driver_id = $2)
          AND ($3::text IS NULL OR a.status = $3)
          AND ($4::bigint IS NULL OR a.id < $4)
        ORDER BY a.id DESC
        LIMIT $5`,
      [query.rideId ?? null, query.driverId ?? null, query.status ?? null, query.cursor ?? null, query.limit + 1],
    );
    const page = rows.slice(0, query.limit);
    return {
      data: page,
      meta: { limit: query.limit, nextCursor: rows.length > query.limit ? page[page.length - 1].id : null },
    };
  }

  /** One ride's dispatch: where it stands and every offer made, oldest first (the timeline). */
  async rideDispatch(rideId: number) {
    const [ride]: {
      rideId: number;
      rideStatus: string;
      dispatchStatus: DispatchStatus;
      startedAt: Date | null;
      finishedAt: Date | null;
    }[] = await this.dataSource.query(
      `SELECT id AS "rideId", status AS "rideStatus", dispatch_status AS "dispatchStatus",
              dispatch_started_at AS "startedAt", dispatch_finished_at AS "finishedAt"
         FROM rides WHERE id = $1`,
      [rideId],
    );
    if (!ride) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    const attempts = await this.dataSource.query(
      `SELECT ${ATTEMPT_COLUMNS}
         FROM dispatch_attempts a JOIN users u ON u.id = a.driver_id
        WHERE a.ride_id = $1 ORDER BY a.id`,
      [rideId],
    );
    return { ...ride, attempts };
  }
}
