import {
  fareLegs,
  handoverDeadline,
  MIN_FARE_PAISA,
  proRatedFarePaisa,
  stretches,
  type LegForSplit,
} from './ride-legs.js';

/** About 1 km of latitude. */
const KM = 1 / 111.195;
const at = (km: number) => ({ lat: 23.8 + km * KM, lng: 90.4 });
const t = (minute: number) => new Date(Date.UTC(2026, 11, 16, 8, minute));

describe('ride legs (R13)', () => {
  // Driver 1 drove from the start until the breakdown 3 km north at 08:20; driver 2 took over.
  const legs: LegForSplit[] = [
    { legNo: 2, driverId: 2, brokeDownAt: null, breakdown: null },
    { legNo: 1, driverId: 1, brokeDownAt: t(20), breakdown: at(3) },
  ];

  it('splits what a passenger rode at each breakdown, in driving order', () => {
    const rode = stretches({ pickup: at(0), pickedUpAt: t(5) }, legs, at(8));
    expect(rode.map((s) => s.driverId)).toEqual([1, 2]);
    expect(rode[0].metres).toBeCloseTo(3000, -1);
    expect(rode[1].metres).toBeCloseTo(5000, -1);
  });

  it('gives a passenger picked up after the breakdown only to the new driver', () => {
    const rode = stretches({ pickup: at(4), pickedUpAt: t(30) }, legs, at(6));
    expect(rode).toHaveLength(1);
    expect(rode[0]).toMatchObject({ legNo: 2, driverId: 2 });
    expect(rode[0].metres).toBeCloseTo(2000, -1);
  });

  it('weighs the fare by metres, the dropping driver last', () => {
    const split = fareLegs({ pickup: at(0), pickedUpAt: t(5) }, legs, at(8), 2);
    expect(split.map((l) => l.driverId)).toEqual([1, 2]);
    expect(split[0].weight / split[1].weight).toBeCloseTo(3 / 5, 2);
  });

  it('gives a ride with no legs to the one driver who dropped the passenger off', () => {
    expect(fareLegs({ pickup: at(0), pickedUpAt: t(5) }, [], at(8), 7)).toEqual([{ driverId: 7, weight: 1 }]);
  });

  it('follows a ride through two breakdowns', () => {
    const three: LegForSplit[] = [
      { legNo: 1, driverId: 1, brokeDownAt: t(20), breakdown: at(2) },
      { legNo: 2, driverId: 2, brokeDownAt: t(40), breakdown: at(5) },
      { legNo: 3, driverId: 3, brokeDownAt: null, breakdown: null },
    ];
    const rode = stretches({ pickup: at(0), pickedUpAt: t(5) }, three, at(6));
    expect(rode.map((s) => Math.round(s.metres / 100) * 100)).toEqual([2000, 3000, 1000]);
  });

  it('ends at the last breakdown when nobody took over', () => {
    const failed: LegForSplit[] = [{ legNo: 1, driverId: 1, brokeDownAt: t(20), breakdown: at(3) }];
    const rode = stretches({ pickup: at(1), pickedUpAt: t(5) }, failed, at(3));
    expect(rode).toHaveLength(1);
    expect(rode[0].metres).toBeCloseTo(2000, -1);
  });

  describe('the pro-rated fare when nobody takes over (FR-HO-4)', () => {
    it('charges the share of the trip already ridden', () => {
      expect(proRatedFarePaisa(30_000, 2_000, 3_000)).toBe(12_000);
    });

    it('never charges more than the locked fare', () => {
      expect(proRatedFarePaisa(30_000, 5_000, 0)).toBe(30_000);
    });

    it('keeps the smallest fare the database allows when nothing was ridden', () => {
      expect(proRatedFarePaisa(30_000, 0, 5_000)).toBe(MIN_FARE_PAISA);
    });

    it('keeps the fare when the distances are unknown', () => {
      expect(proRatedFarePaisa(30_000, 0, 0)).toBe(30_000);
    });
  });

  it('closes the handover window 10 minutes after the breakdown', () => {
    expect(handoverDeadline(t(20)).toISOString()).toBe(t(30).toISOString());
  });
});
