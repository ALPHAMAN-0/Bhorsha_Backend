import { seatWords } from './rides';
import type { Offer, OfferEnd, OpenRide } from './types';

/** An offer and when it ends by this phone's clock. */
export interface TimedOffer {
  offer: Offer;
  endsAt: number;
}

/**
 * The offer to show after hearing of one from the socket or the API. The end is counted from
 * "seconds left", never from the server's time of day: a phone clock that is a minute off would
 * hide a 12-second offer. For an offer already on screen the earlier end stays, so its countdown
 * never jumps back up.
 */
export function heldOffer(
  held: TimedOffer | null,
  offer: Offer | null | undefined,
  now: number,
): TimedOffer | null {
  if (!offer || offer.expiresInSeconds <= 0) {
    return null;
  }
  const endsAt = now + offer.expiresInSeconds * 1000;
  return held?.offer.offerId === offer.offerId && held.endsAt <= endsAt
    ? held
    : { offer, endsAt };
}

/** GET /rides/open answers for both ways of working: dispatch's one offer, or a list to pick from. */
export function splitOpenRides(rides: OpenRide[]): {
  offer: Offer | null;
  list: OpenRide[];
} {
  return {
    offer: rides.find((ride) => ride.offer)?.offer ?? null,
    list: rides.filter((ride) => !ride.offer),
  };
}

const END_WORDS: Record<OfferEnd, string> = {
  EXPIRED: 'That offer ran out.',
  TAKEN: 'Another driver took that ride.',
  CANCELLED: 'The rider cancelled that ride.',
  NO_DRIVERS: 'That offer is closed.',
};

export function offerEndWords(reason: OfferEnd): string {
  return END_WORDS[reason] ?? END_WORDS.NO_DRIVERS;
}

/** "Solo ride", or "Shared ride · 2 seats left". */
export function rideKind(ride: {
  isShared: boolean;
  seatsFree: number;
}): string {
  return ride.isShared
    ? `Shared ride · ${seatWords(ride.seatsFree)} left`
    : 'Solo ride';
}

/** "4 min" for 220 seconds: rounded up, at least 1. */
export function minutesWords(seconds: number): string {
  return `${Math.max(1, Math.ceil(seconds / 60))} min`;
}
