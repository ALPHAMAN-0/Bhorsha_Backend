import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DEFAULT_CITY } from './realtime.service.js';

const DRIVERS_SQL = `
SELECT dp.user_id AS "driverId",
       dp.last_lat::float8 AS lat,
       dp.last_lng::float8 AS lng,
       dp.last_location_at AS "lastLocationAt",
       COALESCE((SELECT json_agg(DISTINCT v.type::text) FROM vehicles v
                  WHERE v.driver_id = dp.user_id AND v.deleted_at IS NULL), '[]'::json) AS "vehicleTypes",
       r.id AS "rideId",
       r.status AS "rideStatus"
  FROM driver_profiles dp
  LEFT JOIN rides r ON r.driver_id = dp.user_id AND r.status IN ('ACCEPTED', 'ARRIVED', 'IN_PROGRESS', 'AWAITING_HANDOVER')
 WHERE dp.status = 'ONLINE'
 ORDER BY dp.user_id
 LIMIT 1000`;

/**
 * The rides that are not over. Migration 1796630012000 has a partial index on rides (id DESC) with
 * this exact predicate, so the snapshot reads only the live rides, not the whole primary key.
 */
export const LIVE_RIDES_PREDICATE = "status NOT IN ('COMPLETED', 'CANCELLED')";

const RIDES_SQL = `
SELECT id AS "rideId", status, version, vehicle_type AS "vehicleType", driver_id AS "driverId",
       is_shared AS "isShared", seats_free AS "seatsFree", created_at AS "createdAt"
  FROM rides
 WHERE ${LIVE_RIDES_PREDICATE}
 ORDER BY id DESC
 LIMIT 1000`;

export interface OpsDriver {
  driverId: number;
  lat: number | null;
  lng: number | null;
  lastLocationAt: Date | null;
  vehicleTypes: string[];
  rideId: number | null;
  rideStatus: string | null;
}

export interface OpsRide {
  rideId: number;
  status: string;
  version: number;
  vehicleType: string;
  driverId: number | null;
  isShared: boolean;
  seatsFree: number;
  createdAt: Date;
}

/** The first paint of the ops console map, before the /ops socket updates arrive. */
@Injectable()
export class OpsLiveService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async snapshot(): Promise<{ city: string; at: string; drivers: OpsDriver[]; rides: OpsRide[] }> {
    const [drivers, rides]: [OpsDriver[], OpsRide[]] = await Promise.all([
      this.dataSource.query(DRIVERS_SQL),
      this.dataSource.query(RIDES_SQL),
    ]);
    return { city: DEFAULT_CITY, at: new Date().toISOString(), drivers, rides };
  }
}
