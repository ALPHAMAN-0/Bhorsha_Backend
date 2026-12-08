/** What dispatch knows about one offer of the ride's current round. */
export interface AttemptState {
  driverId: number;
  mode: 'SEQUENTIAL' | 'WAVE';
  status: 'OFFERED' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'WITHDRAWN';
  /** OFFERED and not past its expiry (by the database clock). */
  open: boolean;
}

export interface PlanSettings {
  /** How many offers go out one by one before the wave. */
  sequentialOffers: number;
  /** How many drivers the wave offers to at the same moment. */
  waveSize: number;
}

export type Step =
  /** An offer is still open: nothing to do until it is answered or expires. */
  | { kind: 'WAIT' }
  /** Offer to the next `count` best candidates (1 in the sequence, the wave size in the wave). */
  | { kind: 'OFFER'; mode: 'SEQUENTIAL' | 'WAVE'; count: number }
  /** The sequence and the wave are over without an acceptance. */
  | { kind: 'GIVE_UP' };

/**
 * The dispatch rule (README §11), pure: offer to one driver at a time; after `sequentialOffers`
 * offers that were declined or expired, offer to the next `waveSize` drivers together; when the
 * wave is over too, give up. Called whenever an offer closes (a decline, an expiry) and after a
 * booking, so a decline moves on at once, without waiting for the next job run.
 */
export function nextStep(attempts: readonly AttemptState[], settings: PlanSettings): Step {
  if (attempts.some((a) => a.open)) {
    return { kind: 'WAIT' };
  }
  if (attempts.some((a) => a.mode === 'WAVE')) {
    return { kind: 'GIVE_UP' };
  }
  const sequential = attempts.filter((a) => a.mode === 'SEQUENTIAL').length;
  if (sequential < settings.sequentialOffers) {
    return { kind: 'OFFER', mode: 'SEQUENTIAL', count: 1 };
  }
  return { kind: 'OFFER', mode: 'WAVE', count: settings.waveSize };
}
