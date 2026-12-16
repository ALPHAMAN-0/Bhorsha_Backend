import type { FareLeg } from '../ledger/ledger.service.js';
import { straightLineMeters, type Point } from './trip-views.js';

/**
 * Breakdown handover (R13, README §11): a driver whose vehicle breaks down mid-trip hands the ride
 * over. Nearby drivers have this long to take it; after that the ride ends (HANDOVER_FAILED).
 */
export const HANDOVER_MINUTES = 10;

/**
 * The smallest fare a seat can keep: the database keeps every fare above zero
 * (ck_ride_passengers_fare), so a ride that broke down where the passenger got in costs Tk 0.01.
 */
export const MIN_FARE_PAISA = 1;

/** One leg of a ride, as the fare split needs it. */
export interface LegForSplit {
  legNo: number;
  driverId: number;
  /** Null while the leg is still driven (or it ended with the ride). */
  brokeDownAt: Date | null;
  breakdown: Point | null;
}

/** One passenger's ride, as the fare split needs it. */
export interface SeatForSplit {
  pickup: Point;
  pickedUpAt: Date;
}

export interface Stretch {
  legNo: number;
  driverId: number;
  metres: number;
}

/**
 * What the passenger rode in each leg, in driving order: from their pickup to each breakdown that
 * happened while they were on board, and then from the last breakdown to `end` in the leg still
 * driven. Straight lines, like the pickup ETA, until a road-routing provider exists.
 */
export function stretches(seat: SeatForSplit, legs: readonly LegForSplit[], end: Point): Stretch[] {
  const onBoard = [...legs]
    .sort((a, b) => a.legNo - b.legNo)
    .filter((leg) => leg.brokeDownAt === null || leg.brokeDownAt > seat.pickedUpAt);
  let from = seat.pickup;
  return onBoard.map((leg) => {
    const to = leg.breakdown ?? end;
    const metres = Math.round(straightLineMeters(from, to));
    from = to;
    return { legNo: leg.legNo, driverId: leg.driverId, metres };
  });
}

/**
 * How the fare is split (FR-HO-3): each driver by the metres they drove this passenger. A ride with
 * no legs had one driver, who takes it all. The last leg is the driver who drops the passenger off
 * and collects the cash (LedgerService.settleFare).
 */
export function fareLegs(
  seat: SeatForSplit,
  legs: readonly LegForSplit[],
  end: Point,
  droppedBy: number,
): FareLeg[] {
  const rode = stretches(seat, legs, end);
  if (rode.length === 0) {
    return [{ driverId: droppedBy, weight: 1 }];
  }
  return rode.map((s) => ({ driverId: s.driverId, weight: s.metres }));
}

/**
 * FR-HO-4: nobody took over, so the passenger pays only for the share of the trip already ridden:
 * the metres ridden over those plus the metres still left to the drop-off.
 */
export function proRatedFarePaisa(farePaisa: number, riddenM: number, leftM: number): number {
  const total = riddenM + leftM;
  if (total <= 0) {
    return farePaisa;
  }
  return Math.min(farePaisa, Math.max(MIN_FARE_PAISA, Math.round((farePaisa * riddenM) / total)));
}

/** When the handover window of a breakdown closes. */
export const handoverDeadline = (brokeDownAt: Date): Date =>
  new Date(brokeDownAt.getTime() + HANDOVER_MINUTES * 60_000);
