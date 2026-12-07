import type { Passenger, Point, Ride } from './types';

/** A ride the driver is still running. */
export const RUNNING_STATUSES: readonly string[] = [
  'ACCEPTED',
  'ARRIVED',
  'IN_PROGRESS',
];

/** The API lets the driver mark a no-show 5 minutes after arriving (README §12). */
export const NO_SHOW_WAIT_MS = 5 * 60_000;

/** The driver's running ride, if any, from GET /rides/my. */
export function activeRideOf(
  rides: Ride[],
  driverId: number,
): Ride | undefined {
  return rides.find(
    (ride) =>
      ride.driver_id === driverId && RUNNING_STATUSES.includes(ride.status),
  );
}

export function isFinished(ride: Ride): boolean {
  return ride.status === 'COMPLETED' || ride.status === 'CANCELLED';
}

/** Someone the driver has not yet reached: "I've arrived" goes to them next. */
export function hasWaitingPassenger(ride: Ride): boolean {
  return ride.passengers.some((p) => p.status === 'CONFIRMED' && !p.arrived_at);
}

/** The driver can cancel the whole ride only before anyone is on board. */
export function canCancel(ride: Ride): boolean {
  return (
    RUNNING_STATUSES.includes(ride.status) &&
    !ride.passengers.some((p) => p.status === 'PICKED_UP')
  );
}

/** The driver is at this rider's pickup and can take the PIN. */
export function isWaitingAtPickup(passenger: Passenger): boolean {
  return passenger.status === 'CONFIRMED' && Boolean(passenger.arrived_at);
}

/** Seconds until a no-show is allowed; 0 when it is allowed now. */
export function noShowSecondsLeft(arrivedAt: string, now: number): number {
  const allowedAt = new Date(arrivedAt).getTime() + NO_SHOW_WAIT_MS;
  return Math.max(0, Math.ceil((allowedAt - now) / 1000));
}

/** 2:05 for 125 seconds. */
export function formatWait(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

export function formatTk(amount: number): string {
  return `Tk ${amount.toFixed(2)}`;
}

/** "Nusrat ★ 4.5", or "new rider" before anyone has rated them. */
export function riderLabel(passenger: Passenger): string {
  const name = passenger.rider_first_name ?? `Rider #${passenger.rider_id}`;
  const rating =
    passenger.rider_rating == null
      ? 'new rider'
      : `★ ${passenger.rider_rating.toFixed(1)}`;
  return `${name} · ${rating}`;
}

/** A map of the stop, for turn-by-turn in the phone's map app. */
export function mapLink(point: Point): string {
  return `https://www.openstreetmap.org/?mlat=${point.lat}&mlon=${point.lng}#map=17/${point.lat}/${point.lng}`;
}
