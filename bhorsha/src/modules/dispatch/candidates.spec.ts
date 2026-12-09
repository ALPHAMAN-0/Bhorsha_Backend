import type { NearbyDriver } from '../realtime/location-store.js';
import { type Candidate, compareCandidates, rankCandidates, searchCandidates, toCandidate } from './candidates.js';

const T = new Date('2026-12-08T10:00:00Z');
const candidate = (over: Partial<Candidate> & { driverId: number }): Candidate => ({
  distanceM: 1000,
  etaSeconds: 180,
  idleSince: T,
  rating: 4.5,
  ...over,
});

describe('rankCandidates', () => {
  it('puts the shortest pickup ETA first', () => {
    const ranked = rankCandidates([
      candidate({ driverId: 1, etaSeconds: 300 }),
      candidate({ driverId: 2, etaSeconds: 60 }),
      candidate({ driverId: 3, etaSeconds: 120 }),
    ]);
    expect(ranked.map((c) => c.driverId)).toEqual([2, 3, 1]);
  });

  it('breaks an ETA tie by the longest idle time', () => {
    const ranked = rankCandidates([
      candidate({ driverId: 1, idleSince: new Date(T.getTime() - 60_000) }),
      candidate({ driverId: 2, idleSince: new Date(T.getTime() - 3_600_000) }),
      candidate({ driverId: 3, idleSince: T }),
    ]);
    expect(ranked.map((c) => c.driverId)).toEqual([2, 1, 3]);
  });

  it('then by the best rating, unrated drivers after rated ones', () => {
    const ranked = rankCandidates([
      candidate({ driverId: 1, rating: null }),
      candidate({ driverId: 2, rating: 4.2 }),
      candidate({ driverId: 3, rating: 4.9 }),
    ]);
    expect(ranked.map((c) => c.driverId)).toEqual([3, 2, 1]);
  });

  it('finally by the lowest id, so the order is stable', () => {
    const ranked = rankCandidates([candidate({ driverId: 9 }), candidate({ driverId: 4 })]);
    expect(ranked.map((c) => c.driverId)).toEqual([4, 9]);
  });

  it('lets a shorter ETA beat a longer idle time and a better rating', () => {
    const a = candidate({ driverId: 1, etaSeconds: 100, rating: 3, idleSince: T });
    const b = candidate({ driverId: 2, etaSeconds: 101, rating: 5, idleSince: new Date(0) });
    expect(compareCandidates(a, b)).toBeLessThan(0);
  });

  it('does not change the list it is given', () => {
    const list = [candidate({ driverId: 2, etaSeconds: 9 }), candidate({ driverId: 1, etaSeconds: 1 })];
    rankCandidates(list);
    expect(list.map((c) => c.driverId)).toEqual([2, 1]);
  });
});

describe('toCandidate', () => {
  it('turns the distance into metres and a straight-line ETA at the given speed', () => {
    const made = toCandidate({ driverId: 5, distanceKm: 1.2 }, { idleSince: T, rating: null }, 36);
    expect(made).toMatchObject({ driverId: 5, distanceM: 1200, etaSeconds: 120, rating: null });
  });
});

describe('searchCandidates (radius widening)', () => {
  const plan = { radiusKm: 3, wideRadiusKm: 5, minNearby: 5, candidateLimit: 15 };
  const near = (n: number): NearbyDriver[] => Array.from({ length: n }, (_, i) => ({ driverId: i + 1, distanceKm: 0.5 + i * 0.1 }));
  const all = async (list: NearbyDriver[]) => list.map((n) => toCandidate(n, { idleSince: T, rating: 4 }, 20));

  it('keeps the 3 km result when it has 5 or more eligible drivers', async () => {
    const search = vi.fn(async () => near(5));
    const found = await searchCandidates(plan, search, all);
    expect(found).toHaveLength(5);
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith(3, 15);
  });

  it('widens to 5 km with fewer than 5 eligible drivers', async () => {
    const search = vi.fn(async (radius: number) => near(radius === 3 ? 4 : 7));
    const found = await searchCandidates(plan, search, all);
    expect(search.mock.calls).toEqual([[3, 15], [5, 15]]);
    expect(found).toHaveLength(7);
  });

  it('counts the drivers left after the filters, not the ones the store found', async () => {
    const search = vi.fn(async (radius: number) => near(radius === 3 ? 10 : 12));
    const onlyTwo = async (list: NearbyDriver[]) => (await all(list)).slice(0, 2);
    const found = await searchCandidates(plan, search, onlyTwo);
    expect(search).toHaveBeenCalledTimes(2);
    expect(found).toHaveLength(2);
  });

  it('does not search again when the wide radius is no wider', async () => {
    const search = vi.fn(async () => near(2));
    await searchCandidates({ ...plan, wideRadiusKm: 3 }, search, all);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('returns nobody when nobody is near, and ranks what it finds', async () => {
    expect(await searchCandidates(plan, async () => [], all)).toEqual([]);
    const far = await searchCandidates(
      plan,
      async () => [{ driverId: 1, distanceKm: 2 }, { driverId: 2, distanceKm: 0.3 }],
      all,
    );
    expect(far.map((c) => c.driverId)).toEqual([2, 1]);
  });
});
