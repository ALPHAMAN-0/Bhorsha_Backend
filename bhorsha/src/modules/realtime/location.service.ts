import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import type { VehicleType } from '../fleet/vehicle-type.js';
import {
  type DriverState,
  LOCATION_STORE,
  type LocationStore,
  type NearbyDriver,
  SWEEP_EVERY_MS,
} from './location-store.js';
import { RealtimeService } from './realtime.service.js';

/** A breadcrumb is saved at most this often per driver. */
export const BREADCRUMB_EVERY_MS = 15_000;
export const DEFAULT_STALE_SECONDS = 15;

const CONTEXT_SQL = `
SELECT COALESCE((SELECT json_agg(v.type::text) FROM vehicles v
                  WHERE v.driver_id = $1 AND v.deleted_at IS NULL), '[]'::json) AS types,
       COALESCE((SELECT json_agg(json_build_object('id', r.id, 'status', r.status) ORDER BY r.id) FROM rides r
                  WHERE r.driver_id = $1 AND r.status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS')), '[]'::json) AS rides`;

export interface LocationInput {
  driverId: number;
  /** The driver's availability in driver_profiles (ONLINE or OFFLINE). */
  status: string;
  lat: number;
  lng: number;
  accuracyM?: number | null;
  at?: Date;
}

/**
 * The location pipeline (README §10): each accepted ping updates the store, goes out to the
 * ride rooms and ops, and, while a ride is in progress, becomes a breadcrumb about every 15 s.
 * Postgres (driver_profiles) is written by DriversService; nothing here can fail that request.
 */
@Injectable()
export class LocationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LocationService.name);
  private readonly staleMs: number;
  private readonly lastCrumb = new Map<number, number>();
  private readonly sweeper: IntervalJob;

  constructor(
    @Inject(LOCATION_STORE) private readonly store: LocationStore,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(ConfigService) config: ConfigService,
  ) {
    this.staleMs = Number(config.get('REALTIME_STALE_SECONDS') || DEFAULT_STALE_SECONDS) * 1000;
    this.sweeper = new IntervalJob('LocationSweep', SWEEP_EVERY_MS, () => this.sweep());
  }

  onModuleInit(): void {
    this.sweeper.start();
  }

  async onModuleDestroy(): Promise<void> {
    this.sweeper.stop();
    await this.store.close();
  }

  /** Removes drivers not seen lately from the GEO sets (every 5 s) and forgets old breadcrumb clocks. */
  async sweep(): Promise<number[]> {
    const removed = await this.store.sweep(this.staleMs);
    const old = Date.now() - 2 * BREADCRUMB_EVERY_MS;
    for (const [driverId, at] of this.lastCrumb) {
      if (at < old) {
        this.lastCrumb.delete(driverId);
      }
    }
    return removed;
  }

  /** Handles one accepted ping. Never throws: a Redis or socket failure must not fail the PUT. */
  async record(input: LocationInput): Promise<void> {
    try {
      const at = input.at ?? new Date();
      const [context]: { types: VehicleType[]; rides: { id: number; status: string }[] }[] =
        await this.dataSource.query(CONTEXT_SQL, [input.driverId]);
      const rides = context?.rides ?? [];
      await this.store.update({
        driverId: input.driverId,
        lat: input.lat,
        lng: input.lng,
        at: at.getTime(),
        accuracyM: input.accuracyM ?? null,
        rideId: rides[0]?.id ?? null,
        vehicleTypes: context?.types ?? [],
        available: input.status === 'ONLINE' && rides.length === 0,
      });
      this.realtime.driverLocation(
        input.driverId,
        rides.map((ride) => ride.id),
        input.lat,
        input.lng,
        at,
      );
      const riding = rides.find((ride) => ride.status === 'IN_PROGRESS');
      if (riding) {
        await this.breadcrumb(input.driverId, riding.id, input.lat, input.lng, at);
      } else {
        this.lastCrumb.delete(input.driverId); // no ride in progress: nothing to rate-limit, nothing to keep
      }
    } catch (error) {
      this.logger.warn(`Location of driver ${input.driverId} not published: ${(error as Error).message}`);
    }
  }

  /** A driver went offline: out of the GEO sets at once. Never throws. */
  async driverOffline(driverId: number): Promise<void> {
    this.lastCrumb.delete(driverId);
    try {
      await this.store.remove(driverId);
    } catch (error) {
      this.logger.warn(`Driver ${driverId} not removed from the store: ${(error as Error).message}`);
    }
  }

  /** For dispatch (S10): available drivers of a vehicle type within the radius, nearest first. */
  nearbyDrivers(
    vehicleType: VehicleType,
    lat: number,
    lng: number,
    radiusKm: number,
    limit: number,
  ): Promise<NearbyDriver[]> {
    return this.store.nearbyDrivers(vehicleType, lat, lng, radiusKm, limit);
  }

  /** The driver's live state, or null once it expired (15 s without a ping). */
  stateOf(driverId: number): Promise<DriverState | null> {
    return this.store.getState(driverId);
  }

  private async breadcrumb(driverId: number, rideId: number, lat: number, lng: number, at: Date): Promise<void> {
    const last = this.lastCrumb.get(driverId);
    if (last !== undefined && at.getTime() - last < BREADCRUMB_EVERY_MS) {
      return;
    }
    this.lastCrumb.set(driverId, at.getTime());
    await this.dataSource.query(
      'INSERT INTO ride_breadcrumbs (ride_id, driver_id, lat, lng, recorded_at) VALUES ($1, $2, $3, $4, $5)',
      [rideId, driverId, lat, lng, at],
    );
  }
}
