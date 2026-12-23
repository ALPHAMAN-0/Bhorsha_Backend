import { secondsUntil } from './clock';
import { riderName } from './rides';
import type { JoinRequest, OpenRide, Ride, RouteOffer } from './types';

/** Riders waiting for this driver's answer, the one that ends first on top. */
export function requestsToAnswer(
  requests: JoinRequest[],
  driverId: number,
  now: number,
): JoinRequest[] {
  return requests
    .filter(
      (r) =>
        r.initiated_by === 'RIDER' &&
        r.driver_id === driverId &&
        r.status === 'PENDING' &&
        secondsUntil(r.expires_at, now) > 0,
    )
    .sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));
}

/** The driver's invites for a ride, newest first. */
export function invitesFor(
  requests: JoinRequest[],
  driverId: number,
  rideId: number,
): JoinRequest[] {
  return requests.filter(
    (r) =>
      r.initiated_by === 'DRIVER' &&
      r.driver_id === driverId &&
      r.ride_id === rideId,
  );
}

export function inviteWords(invite: JoinRequest): string {
  const rider = riderName(invite);
  switch (invite.status) {
    case 'PENDING':
      return `Waiting for ${rider}`;
    case 'ACCEPTED':
      return `${rider} joined your ride`;
    case 'DECLINED':
      return `${rider} said no`;
    default:
      return `${rider} did not answer`;
  }
}

/** What a match costs the driver: "Adds 6 min · pickup in 4 min · 2 more stops". */
export function matchWords(match: NonNullable<JoinRequest['match']>): string {
  return [
    `Adds ${match.added_minutes} min`,
    `pickup in ${match.pickup_eta_minutes} min`,
    `${match.extra_stops} more ${match.extra_stops === 1 ? 'stop' : 'stops'}`,
  ].join(' · ');
}

/** Riders waiting nearby whom this shared ride could take: same vehicle type, not an offer. */
export function invitable(rides: OpenRide[], ride: Ride): OpenRide[] {
  return rides.filter(
    (open) =>
      !open.offer &&
      open.rideId !== ride.id &&
      open.vehicleType === ride.vehicle_type,
  );
}

/** The offer as the API last gave it, unless its time has run out since. */
export function isOfferOpen(
  offer: RouteOffer | null | undefined,
  now: number,
): offer is RouteOffer {
  return offer != null && secondsUntil(offer.expiresAt, now) > 0;
}
