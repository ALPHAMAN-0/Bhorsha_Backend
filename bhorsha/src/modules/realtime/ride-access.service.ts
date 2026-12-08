import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface RideAccess {
  rideId: number;
  status: string;
  version: number;
  driverId: number | null;
  isDriver: boolean;
  isPassenger: boolean;
}

const ACCESS_SQL = `
SELECT r.id AS "rideId", r.status, r.version, r.driver_id AS "driverId",
       (r.driver_id = $2) AS "isDriver",
       EXISTS (SELECT 1 FROM ride_passengers p
                WHERE p.ride_id = r.id AND p.rider_id = $2
                  AND p.status IN ('CONFIRMED', 'PICKED_UP')) AS "isPassenger"
  FROM rides r
 WHERE r.id = $1`;

/** Who belongs to a ride: its driver and the riders whose seat is still live. Read from the database. */
@Injectable()
export class RideAccessService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /** The ride, with the user's part in it. Null when there is no such ride. */
  async find(userId: number, rideId: number): Promise<RideAccess | null> {
    const [row]: (Omit<RideAccess, 'isDriver'> & { isDriver: boolean | null })[] = await this.dataSource.query(
      ACCESS_SQL,
      [rideId, userId],
    );
    return row ? { ...row, isDriver: row.isDriver === true } : null;
  }

  /** The ride only when this user is its driver or one of its own passengers. */
  async asMember(userId: number, rideId: number): Promise<RideAccess | null> {
    const access = await this.find(userId, rideId);
    return access && (access.isDriver || access.isPassenger) ? access : null;
  }
}
