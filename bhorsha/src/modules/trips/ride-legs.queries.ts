import type { Tx } from '../../common/transaction.js';
import type { FareLeg } from '../ledger/ledger.service.js';
import { fareLegs, type LegForSplit } from './ride-legs.js';
import type { Point } from './trip-views.js';

/** A row of ride_legs (R13). */
export interface LegRow {
  leg_no: number;
  driver_id: number;
  vehicle_id: number;
  started_at: Date;
  broke_down_at: Date | null;
  breakdown_lat: string | number | null;
  breakdown_lng: string | number | null;
  breakdown_note: string | null;
}

export const LEGS_SQL = `
SELECT leg_no, driver_id, vehicle_id, started_at, broke_down_at, breakdown_lat, breakdown_lng, breakdown_note
  FROM ride_legs
 WHERE ride_id = $1
 ORDER BY leg_no`;

export const toLegForSplit = (row: LegRow): LegForSplit => ({
  legNo: Number(row.leg_no),
  driverId: Number(row.driver_id),
  brokeDownAt: row.broke_down_at === null ? null : new Date(row.broke_down_at),
  breakdown:
    row.breakdown_lat === null || row.breakdown_lng === null
      ? null
      : { lat: Number(row.breakdown_lat), lng: Number(row.breakdown_lng) },
});

/** The legs of a ride, in driving order, as the fare split needs them. */
export async function legsOf(tx: Tx, rideId: number): Promise<LegForSplit[]> {
  return (await tx.rows<LegRow>(LEGS_SQL, [rideId])).map(toLegForSplit);
}

/**
 * The legs of a fare at a drop-off (FR-HO-3): by the metres each driver drove this passenger. A
 * ride that never broke down has no legs, and the one driver takes the whole fare.
 */
export async function fareLegsAtDropOff(
  tx: Tx,
  rideId: number,
  seat: { pickup: Point; pickedUpAt: Date },
  drop: Point,
  droppedBy: number,
): Promise<FareLeg[]> {
  return fareLegs(seat, await legsOf(tx, rideId), drop, droppedBy);
}
