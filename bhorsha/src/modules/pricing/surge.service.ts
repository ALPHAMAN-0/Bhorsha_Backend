import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { VehicleType } from '../fleet/vehicle-type.js';

/** Surge never goes above this, whatever the demand (README section 13, FR-PR-4). */
export const MAX_SURGE = 1.5;
const DEFAULT_SURGE_STEP = 0.25;
/** The same radius and age as the open-rides list drivers see (driver-rides.service.ts). */
const SURGE_RADIUS_KM = 3;
const OPEN_REQUEST_WINDOW = '10 minutes';

export interface SurgeResult {
  multiplier: number;
  /** What the rider sees next to the fare; null when there is no surge. */
  label: string | null;
  openRequests: number;
  onlineDrivers: number;
}

/**
 * The surge multiplier for the demand (open requests) and supply (online drivers):
 * 1 while there is at most one request per driver, then `step` more for each extra request per
 * driver, rounded to 2 decimals and clamped to 1.0 .. MAX_SURGE.
 */
export function surgeMultiplier(
  openRequests: number,
  onlineDrivers: number,
  step: number = DEFAULT_SURGE_STEP,
): number {
  if (!(openRequests > 0) || !(step > 0)) {
    return 1;
  }
  const requestsPerDriver = openRequests / Math.max(onlineDrivers, 1);
  const raw = 1 + Math.max(requestsPerDriver - 1, 0) * step;
  return Math.min(Math.max(Math.round(raw * 100) / 100, 1), MAX_SURGE);
}

/** The label shown to the rider, or null at 1.0. */
export function surgeLabel(multiplier: number): string | null {
  if (multiplier <= 1) {
    return null;
  }
  const capped = multiplier >= MAX_SURGE ? ', the most we ever charge' : '';
  return `High demand: fares are ${multiplier}x right now${capped}`;
}

/*
 * The bounding box (BETWEEN on lat/lng, 110 km per degree: a little less than a real degree, so the
 * box is always a bit wider than the radius) lets the database drop far rows with plain comparisons,
 * and use an index on the driver position, before it runs the trigonometry of the haversine.
 */
const SURGE_COUNTS_SQL = `
WITH pt AS (SELECT $2::numeric AS lat, $3::numeric AS lng)
SELECT
  (SELECT count(*)::int
     FROM rides r
     JOIN ride_passengers p ON p.ride_id = r.id AND p.status = 'CONFIRMED' AND p.join_request_id IS NULL, pt
    WHERE r.status = 'REQUESTED' AND r.vehicle_type = $1::vehicle_type
      AND r.created_at > now() - $4::interval
      AND (pt.lat IS NULL OR (
            p.pickup_lat BETWEEN pt.lat - $5 / 110.0 AND pt.lat + $5 / 110.0
        AND p.pickup_lng BETWEEN pt.lng - $5 / (110.0 * greatest(cos(radians(pt.lat)), 0.01))
                             AND pt.lng + $5 / (110.0 * greatest(cos(radians(pt.lat)), 0.01))
        AND 6371 * 2 * asin(sqrt(
            power(sin(radians(p.pickup_lat - pt.lat) / 2), 2)
          + cos(radians(pt.lat)) * cos(radians(p.pickup_lat))
          * power(sin(radians(p.pickup_lng - pt.lng) / 2), 2))) <= $5))) AS "openRequests",
  (SELECT count(*)::int
     FROM driver_profiles d, pt
    WHERE d.status = 'ONLINE'
      AND EXISTS (SELECT 1 FROM vehicles v
                   WHERE v.driver_id = d.user_id AND v.type = $1::vehicle_type AND v.deleted_at IS NULL)
      AND (pt.lat IS NULL OR (d.last_lat IS NOT NULL AND d.last_lng IS NOT NULL
           AND d.last_lat BETWEEN pt.lat - $5 / 110.0 AND pt.lat + $5 / 110.0
           AND d.last_lng BETWEEN pt.lng - $5 / (110.0 * greatest(cos(radians(pt.lat)), 0.01))
                              AND pt.lng + $5 / (110.0 * greatest(cos(radians(pt.lat)), 0.01))
           AND 6371 * 2 * asin(sqrt(
            power(sin(radians(d.last_lat - pt.lat) / 2), 2)
          + cos(radians(pt.lat)) * cos(radians(d.last_lat))
          * power(sin(radians(d.last_lng - pt.lng) / 2), 2))) <= $5))) AS "onlineDrivers"`;

/**
 * Surge pricing (FR-PR-4): open requests vs ONLINE drivers of the vehicle type within the search
 * radius of the pickup (the whole city when the pickup is not known, like on a quote without a
 * place). Off unless SURGE_ENABLED=true: then it is always 1.0 and the database is not asked.
 */
@Injectable()
export class SurgeService {
  readonly enabled: boolean;
  private readonly step: number;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    config: ConfigService,
  ) {
    this.enabled = String(config.get('SURGE_ENABLED', 'false')) === 'true';
    this.step = Number(config.get('SURGE_STEP', DEFAULT_SURGE_STEP));
  }

  async surgeFor(
    vehicleType: VehicleType,
    pickup?: { lat: number | string; lng: number | string },
  ): Promise<SurgeResult> {
    if (!this.enabled) {
      return { multiplier: 1, label: null, openRequests: 0, onlineDrivers: 0 };
    }
    const [counts] = await this.dataSource.query(SURGE_COUNTS_SQL, [
      vehicleType,
      pickup?.lat ?? null,
      pickup?.lng ?? null,
      OPEN_REQUEST_WINDOW,
      SURGE_RADIUS_KM,
    ]);
    const multiplier = surgeMultiplier(
      counts.openRequests,
      counts.onlineDrivers,
      this.step,
    );
    return {
      multiplier,
      label: surgeLabel(multiplier),
      openRequests: counts.openRequests,
      onlineDrivers: counts.onlineDrivers,
    };
  }
}
