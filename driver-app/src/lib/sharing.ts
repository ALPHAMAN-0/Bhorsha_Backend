import { secondsUntil } from './clock';
import type { JoinRequest, OpenRide, Ride } from './types';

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

const INVITE_WORDS: Record<JoinRequest['status'], string> = {
  PENDING: 'Waiting for the rider',
  ACCEPTED: 'Joined your ride',
  DECLINED: 'The rider said no',
  EXPIRED: 'No answer',
};

export function inviteWords(invite: JoinRequest): string {
  return INVITE_WORDS[invite.status] ?? invite.status;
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

/** The open route offer, kept on this phone: the API has no list of a driver's own offers. */
export interface KeptRouteOffer {
  id: number;
  /** Where to, or null when only its id is known (it was published on another phone). */
  to: string | null;
  seats: number | null;
  expiresAt: string | null;
}

export function isOfferOpen(
  offer: KeptRouteOffer | null,
  now: number,
): offer is KeptRouteOffer {
  return (
    offer !== null &&
    (offer.expiresAt === null || secondsUntil(offer.expiresAt, now) > 0)
  );
}

/** The id in "You already have an open route offer (id 12)", so the driver can take it down. */
export function openOfferIdIn(message: string): number | null {
  const id = /open route offer \(id (\d+)\)/.exec(message)?.[1];
  return id ? Number(id) : null;
}
