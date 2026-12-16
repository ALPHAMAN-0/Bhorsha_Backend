import type { GeoPoint } from '../flood/geometry.js';
import { straightLineMeters } from '../trips/trip-views.js';

/**
 * Automatic matching for shared rides (R10, README §12 "Matching", FR-SH-2), with straight-line
 * travel times at one speed until a road-routing matrix (OSRM) exists. Pure functions: the service
 * reads the candidates, this file decides.
 */

/** A shared ride's driver must be within 2 km of the new pickup. */
export const MATCH_RADIUS_M = 2_000;
/** A route offer must pass within 500 m of both the new pickup and the new drop-off. */
export const OFFER_CORRIDOR_M = 500;
/** The new pickup may be at most 10 minutes away. */
export const MAX_PICKUP_SECONDS = 600;
/** A passenger's detour cap is min(10 min, 40% of their solo trip time). */
export const MAX_DETOUR_SECONDS = 600;
export const DETOUR_SHARE = 0.4;

export type StopKind = 'PICKUP' | 'DROP' | 'END';

/** One stop the driver still has to make. passenger 0 is the rider being matched. */
export interface PlanStop {
  kind: StopKind;
  passenger: number;
  at: GeoPoint;
}

export interface Insertion {
  /** How much longer the whole plan gets. */
  addedSeconds: number;
  /** When the new rider is picked up, from now. */
  pickupEtaSeconds: number;
  /** When the new rider arrives, from now. */
  arrivalEtaSeconds: number;
  stops: PlanStop[];
}

export interface MatchRequest {
  pickup: GeoPoint;
  drop: GeoPoint;
  /** The new rider's solo trip time (their trip distance): their detour cap is taken from it. */
  soloSeconds: number;
}

export const detourCapSeconds = (soloSeconds: number): number =>
  Math.min(MAX_DETOUR_SECONDS, Math.round(DETOUR_SHARE * soloSeconds));

export const travelSeconds = (a: GeoPoint, b: GeoPoint, speedKmh: number): number =>
  Math.ceil(straightLineMeters(a, b) / ((speedKmh * 1000) / 3600));

/** Seconds from now at which each stop is reached, driving from `start` in order. */
export function arrivalTimes(start: GeoPoint, stops: PlanStop[], speedKmh: number): number[] {
  const times: number[] = [];
  let clock = 0;
  let here = start;
  for (const stop of stops) {
    clock += travelSeconds(here, stop.at, speedKmh);
    times.push(clock);
    here = stop.at;
  }
  return times;
}

/**
 * The order the driver is assumed to follow for the stops already promised: the nearest next stop,
 * with every pickup before its drop-off. No stop order is stored yet, so this is the plan the new
 * stops are inserted into ("existing stops keep their order").
 */
export function nearestFirstPlan(start: GeoPoint, stops: PlanStop[]): PlanStop[] {
  const left = [...stops];
  const plan: PlanStop[] = [];
  const picked = new Set(stops.filter((s) => s.kind === 'DROP').map((s) => s.passenger));
  for (const s of stops) if (s.kind === 'PICKUP') picked.delete(s.passenger);
  let here = start;
  while (left.length > 0) {
    const ready = left.filter((s) => s.kind !== 'DROP' || picked.has(s.passenger));
    const ends = ready.filter((s) => s.kind === 'END');
    const pool = ready.length > ends.length ? ready.filter((s) => s.kind !== 'END') : ends;
    pool.sort((a, b) => straightLineMeters(here, a.at) - straightLineMeters(here, b.at));
    const next = pool[0];
    if (!next) {
      break; // a drop-off whose pickup is missing: nothing sensible is left to order
    }
    plan.push(next);
    left.splice(left.indexOf(next), 1);
    if (next.kind === 'PICKUP') picked.add(next.passenger);
    here = next.at;
  }
  return plan;
}

/**
 * The best place for the new pickup and drop-off in the plan: pickup before drop-off, the
 * existing stops in their order (an END stop, a route offer's destination, stays last). Refused
 * when the pickup is more than 10 minutes away, or when anyone, the new rider included, would
 * arrive later than their detour cap allows. null when no insertion passes.
 */
export function bestInsertion(
  start: GeoPoint,
  plan: PlanStop[],
  soloSecondsOf: ReadonlyMap<number, number>,
  request: MatchRequest,
  speedKmh: number,
): Insertion | null {
  const before = arrivalTimes(start, plan, speedKmh);
  const dropBefore = new Map<number, number>();
  plan.forEach((s, i) => s.kind === 'DROP' && dropBefore.set(s.passenger, before[i]));
  const totalBefore = before.at(-1) ?? 0;
  const lastSlot = plan.length > 0 && plan.at(-1)!.kind === 'END' ? plan.length - 1 : plan.length;
  const newCap = detourCapSeconds(request.soloSeconds);
  // The detour is measured in the same straight-line model as the plan; only the cap uses the trip time.
  const direct = travelSeconds(request.pickup, request.drop, speedKmh);
  let best: Insertion | null = null;

  for (let i = 0; i <= lastSlot; i += 1) {
    for (let j = i; j <= lastSlot; j += 1) {
      const stops = [...plan];
      stops.splice(j, 0, { kind: 'DROP', passenger: 0, at: request.drop });
      stops.splice(i, 0, { kind: 'PICKUP', passenger: 0, at: request.pickup });
      const times = arrivalTimes(start, stops, speedKmh);
      const pickupAt = times[i];
      const arriveAt = times[j + 1];
      if (pickupAt > MAX_PICKUP_SECONDS || arriveAt - pickupAt - direct > newCap) {
        continue;
      }
      const lateForSomeone = stops.some((s, k) => {
        if (s.kind !== 'DROP' || s.passenger === 0) return false;
        const solo = soloSecondsOf.get(s.passenger);
        return solo !== undefined && times[k] - (dropBefore.get(s.passenger) ?? times[k]) > detourCapSeconds(solo);
      });
      if (lateForSomeone) {
        continue;
      }
      const addedSeconds = (times.at(-1) ?? 0) - totalBefore;
      if (!best || addedSeconds < best.addedSeconds) {
        best = { addedSeconds, pickupEtaSeconds: pickupAt, arrivalEtaSeconds: arriveAt, stops };
      }
    }
  }
  return best;
}

/** Where p falls along a→b: 0 at a, 1 at b (flat map, fine at city scale). */
export function alongRoute(p: GeoPoint, a: GeoPoint, b: GeoPoint): number {
  const kx = Math.cos((a.lat * Math.PI) / 180);
  const dx = (b.lng - a.lng) * kx;
  const dy = b.lat - a.lat;
  const lengthSq = dx * dx + dy * dy;
  return lengthSq === 0 ? 0 : ((p.lng - a.lng) * kx * dx + (p.lat - a.lat) * dy) / lengthSq;
}

export interface Candidate {
  kind: 'RIDE' | 'ROUTE_OFFER';
  /** The ride id or the route offer id. */
  id: number;
  driverId: number;
  rating: number | null;
  insertion: Insertion;
  coRiders: number;
}

/** README §12 step 4: the least added time wins; then the better rated driver; then the lower id. */
export function pickBest(candidates: Candidate[]): Candidate | null {
  return (
    [...candidates].sort(
      (a, b) =>
        a.insertion.addedSeconds - b.insertion.addedSeconds ||
        (b.rating ?? 0) - (a.rating ?? 0) ||
        a.id - b.id,
    )[0] ?? null
  );
}

/** What the driver and the rider are shown about a match (README §12 "Consent"), stored with the request. */
export function matchInfoOf(candidate: Candidate) {
  const { insertion } = candidate;
  return {
    kind: candidate.kind,
    addedSeconds: insertion.addedSeconds,
    pickupEtaSeconds: insertion.pickupEtaSeconds,
    arrivalEtaSeconds: insertion.arrivalEtaSeconds,
    coRiders: candidate.coRiders,
    stops: insertion.stops
      .filter((s) => s.kind !== 'END')
      .map((s) => ({ kind: s.kind, newRider: s.passenger === 0, lat: s.at.lat, lng: s.at.lng })),
  };
}

export type MatchInfo = ReturnType<typeof matchInfoOf>;
