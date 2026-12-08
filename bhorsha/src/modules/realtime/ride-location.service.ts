import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { type AuthUser, isStaff } from '../../common/guards/auth-user.js';
import { LocationService } from './location.service.js';
import { RideAccessService } from './ride-access.service.js';

export interface DriverLocationView {
  rideId: number;
  rideStatus: string;
  rideVersion: number;
  driverId: number;
  lat: number;
  lng: number;
  /** When the driver's phone sent this position. */
  at: string;
  /** Seconds since then. */
  ageSeconds: number;
}

/** REST fallback for a client whose socket is down: the driver's last known position. */
@Injectable()
export class RideLocationService {
  constructor(
    @Inject(RideAccessService) private readonly access: RideAccessService,
    @Inject(LocationService) private readonly locations: LocationService,
    @Inject(DataSource) private readonly dataSource: DataSource,
  ) {}

  /**
   * Allowed for the ride's driver, its live passengers and staff. Anyone else gets the same 404
   * as for a ride that does not exist. Only the driver's position is returned, never a rider's.
   */
  async lastKnown(user: AuthUser, rideId: number, now: number = Date.now()): Promise<DriverLocationView> {
    const ride = await this.access.find(user.id, rideId);
    if (!ride || !(isStaff(user) || ride.isDriver || ride.isPassenger)) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    if (ride.driverId === null) {
      throw new NotFoundException('This ride has no driver yet');
    }
    const live = await this.locations.stateOf(ride.driverId);
    let position: { lat: number; lng: number; at: number } | null = live;
    if (!position) {
      const [row]: { lat: number | null; lng: number | null; at: Date | null }[] = await this.dataSource.query(
        `SELECT last_lat::float8 AS lat, last_lng::float8 AS lng, last_location_at AS at
           FROM driver_profiles WHERE user_id = $1`,
        [ride.driverId],
      );
      position = row && row.lat !== null && row.lng !== null && row.at ? { lat: row.lat, lng: row.lng, at: row.at.getTime() } : null;
    }
    if (!position) {
      throw new NotFoundException('The driver has not sent a location yet');
    }
    return {
      rideId,
      rideStatus: ride.status,
      rideVersion: Number(ride.version),
      driverId: ride.driverId,
      lat: position.lat,
      lng: position.lng,
      at: new Date(position.at).toISOString(),
      ageSeconds: Math.max(0, Math.round((now - position.at) / 1000)),
    };
  }
}
