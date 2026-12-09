import type { NearbyDriver } from '../realtime/location-store.js';
import { etaSeconds } from '../trips/cancellation-policy.js';

/** A driver who passed every filter, with what the ranking uses. */
export interface Candidate {
  driverId: number;
  distanceM: number;
  /** Straight-line pickup ETA until a road-routing provider exists. */
  etaSeconds: number;
  /** When the driver last finished a ride (or joined): longer idle ranks higher on a tie. */
  idleSince: Date;
  /** Average stars; null for a driver nobody rated yet (ranks after rated ones on a tie). */
  rating: number | null;
}

/**
 * Best first: the shortest pickup ETA; on an equal ETA the driver idle the longest; then the best
 * rating; then the lowest id, so the order never depends on how the rows came back.
 */
export function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    a.etaSeconds - b.etaSeconds ||
    a.idleSince.getTime() - b.idleSince.getTime() ||
    (b.rating ?? 0) - (a.rating ?? 0) ||
    a.driverId - b.driverId
  );
}

export const rankCandidates = (candidates: readonly Candidate[]): Candidate[] =>
  [...candidates].sort(compareCandidates);

export function toCandidate(
  near: NearbyDriver,
  facts: { idleSince: Date; rating: number | null },
  speedKmh: number,
): Candidate {
  const distanceM = Math.round(near.distanceKm * 1000);
  return { driverId: near.driverId, distanceM, etaSeconds: etaSeconds(distanceM, speedKmh), ...facts };
}

export interface SearchPlan {
  radiusKm: number;
  wideRadiusKm: number;
  /** Fewer eligible drivers than this inside the first radius widens the search. */
  minNearby: number;
  candidateLimit: number;
}

/**
 * The nearest `limit` drivers within the radius that pass the filters; with fewer than `minNearby`
 * of them, the search is repeated within the wider radius. `eligible` is the filter (it may keep
 * fewer drivers than it is given).
 */
export async function searchCandidates(
  plan: SearchPlan,
  search: (radiusKm: number, limit: number) => Promise<NearbyDriver[]>,
  eligible: (nearby: NearbyDriver[]) => Promise<Candidate[]>,
): Promise<Candidate[]> {
  const near = await eligible(await search(plan.radiusKm, plan.candidateLimit));
  if (near.length >= plan.minNearby || plan.wideRadiusKm <= plan.radiusKm) {
    return rankCandidates(near);
  }
  return rankCandidates(await eligible(await search(plan.wideRadiusKm, plan.candidateLimit)));
}
