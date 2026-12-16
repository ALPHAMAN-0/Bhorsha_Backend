import {
  alongRoute,
  arrivalTimes,
  bestInsertion,
  type Candidate,
  detourCapSeconds,
  matchInfoOf,
  nearestFirstPlan,
  pickBest,
  type PlanStop,
  travelSeconds,
} from './matching.js';

// Around Dhaka at 20 km/h: 0.001 degrees of latitude is about 111 m, about 20 s.
const SPEED = 20;
const at = (north: number, east = 0) => ({ lat: 23.8 + north * 0.001, lng: 90.4 + east * 0.001 });

describe('detour cap and travel time', () => {
  it('caps a detour at 40% of the solo trip, and never above 10 minutes', () => {
    expect(detourCapSeconds(600)).toBe(240);
    expect(detourCapSeconds(3600)).toBe(600);
  });

  it('times a straight line at the given speed', () => {
    expect(travelSeconds(at(0), at(9), SPEED)).toBe(181); // about 1 km at 20 km/h
    expect(arrivalTimes(at(0), [{ kind: 'DROP', passenger: 1, at: at(9) }], SPEED)).toEqual([181]);
  });
});

describe('nearestFirstPlan', () => {
  it('visits the nearest stop next, but never drops someone before picking them up', () => {
    const stops: PlanStop[] = [
      { kind: 'DROP', passenger: 2, at: at(1) }, // nearest, but rider 2 isn't picked up yet
      { kind: 'PICKUP', passenger: 2, at: at(5) },
      { kind: 'DROP', passenger: 1, at: at(3) }, // rider 1 is on board
    ];
    expect(nearestFirstPlan(at(0), stops).map((s) => `${s.kind}${s.passenger}`)).toEqual(['DROP1', 'PICKUP2', 'DROP2']);
  });

  it('keeps a route offer END last', () => {
    const stops: PlanStop[] = [{ kind: 'END', passenger: -1, at: at(1) }, { kind: 'DROP', passenger: 1, at: at(10) }];
    expect(nearestFirstPlan(at(0), stops).map((s) => s.kind)).toEqual(['DROP', 'END']);
  });
});

describe('bestInsertion', () => {
  // A driver at 0 carrying rider 1 to 40 (about 4.4 km north, a solo trip of about 13 minutes).
  const onboard: PlanStop[] = [{ kind: 'DROP', passenger: 1, at: at(40) }];
  const solo = new Map([[1, 800]]);

  it('slots a rider going the same way in with little added time', () => {
    const fit = bestInsertion(at(0), onboard, solo, { pickup: at(5), drop: at(35), soloSeconds: 600 }, SPEED)!;
    expect(fit.stops.map((s) => `${s.kind}${s.passenger}`)).toEqual(['PICKUP0', 'DROP0', 'DROP1']);
    expect(fit.addedSeconds).toBeLessThanOrEqual(2);
    expect(fit.pickupEtaSeconds).toBeLessThan(120);
  });

  it('refuses a pickup more than 10 minutes away', () => {
    expect(bestInsertion(at(0), onboard, solo, { pickup: at(-40), drop: at(-30), soloSeconds: 200 }, SPEED)).toBeNull();
  });

  it("refuses a detour beyond the onboard rider's cap", () => {
    // 2 km east and back adds about 12 minutes for rider 1, whose cap is 320 s.
    expect(bestInsertion(at(0), onboard, solo, { pickup: at(5, 20), drop: at(10, 20), soloSeconds: 200 }, SPEED)).toBeNull();
  });

  it("refuses a detour beyond the new rider's own cap", () => {
    // Going south first would drop rider 1 at 40 before coming back: far too long for the new rider.
    const southbound = bestInsertion(at(0), onboard, new Map(), { pickup: at(2), drop: at(-30), soloSeconds: 640 }, SPEED);
    expect(southbound?.stops.map((s) => `${s.kind}${s.passenger}`)).toEqual(['PICKUP0', 'DROP0', 'DROP1']);
    expect(bestInsertion(at(0), onboard, solo, { pickup: at(2), drop: at(-30), soloSeconds: 640 }, SPEED)).toBeNull();
  });

  it('inserts before a route offer END and measures the detour from the direct route', () => {
    const plan: PlanStop[] = [{ kind: 'END', passenger: -1, at: at(50) }];
    const fit = bestInsertion(at(0), plan, new Map(), { pickup: at(10), drop: at(30), soloSeconds: 400 }, SPEED)!;
    expect(fit.stops.at(-1)!.kind).toBe('END');
    expect(fit.addedSeconds).toBeLessThanOrEqual(2);
  });
});

describe('alongRoute', () => {
  it('tells which of two points comes first along a route', () => {
    expect(alongRoute(at(10), at(0), at(50))).toBeCloseTo(0.2, 2);
    expect(alongRoute(at(10), at(0), at(50))).toBeLessThan(alongRoute(at(30), at(0), at(50)));
    expect(alongRoute(at(5), at(0), at(0))).toBe(0);
  });
});

describe('pickBest and matchInfoOf', () => {
  const candidate = (id: number, addedSeconds: number, rating: number | null): Candidate => ({
    kind: 'RIDE',
    id,
    driverId: id + 100,
    rating,
    coRiders: 1,
    insertion: {
      addedSeconds,
      pickupEtaSeconds: 90,
      arrivalEtaSeconds: 700,
      stops: [
        { kind: 'PICKUP', passenger: 0, at: at(1) },
        { kind: 'DROP', passenger: 0, at: at(2) },
        { kind: 'DROP', passenger: 7, at: at(3) },
      ],
    },
  });

  it('takes the least added time, then the better rating, then the lower id', () => {
    expect(pickBest([candidate(1, 120, 5), candidate(2, 60, 3)])!.id).toBe(2);
    expect(pickBest([candidate(1, 60, 4.2), candidate(2, 60, 4.8)])!.id).toBe(2);
    expect(pickBest([candidate(3, 60, null), candidate(2, 60, null)])!.id).toBe(2);
    expect(pickBest([])).toBeNull();
  });

  it('keeps what both sides are shown, and marks the new stops', () => {
    const info = matchInfoOf(candidate(1, 60, 4));
    expect(info).toMatchObject({ kind: 'RIDE', addedSeconds: 60, pickupEtaSeconds: 90, arrivalEtaSeconds: 700, coRiders: 1 });
    expect(info.stops.map((s) => s.newRider)).toEqual([true, true, false]);
  });
});
