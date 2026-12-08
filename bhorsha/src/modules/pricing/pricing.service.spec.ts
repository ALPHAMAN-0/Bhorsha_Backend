import { BadRequestException, NotFoundException } from '@nestjs/common';
import { VehicleType } from '../fleet/vehicle-type.js';
import type { FareRule } from './entities/fare-rule.entity.js';
import { computeFare, PricingService } from './pricing.service.js';

const NOW = new Date('2026-11-19T10:00:00Z');

function rule(vehicleType: VehicleType, overrides: Partial<FareRule> = {}): FareRule {
  return {
    id: 2,
    vehicleType,
    basePaisa: 6000,
    perKmPaisa: 2500,
    perMinPaisa: 0,
    baseDistanceM: 2000,
    ceilingBasePaisa: 8500,
    ceilingPerKmPaisa: 3400,
    shareDiscountBps: 2500,
    effectiveFrom: NOW,
    effectiveTo: null,
    updatedBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function setup(found: FareRule | null, extras: { minutes?: number; surge?: number; commissionBps?: number } = {}) {
  const fareRules = { findOne: vi.fn().mockResolvedValue(found) };
  const travelTime = { predictMinutes: vi.fn().mockReturnValue(extras.minutes ?? 20) };
  const surge = {
    surgeFor: vi.fn().mockResolvedValue({
      multiplier: extras.surge ?? 1,
      label: (extras.surge ?? 1) > 1 ? 'High demand' : null,
      openRequests: 0,
      onlineDrivers: 0,
    }),
  };
  const config = { get: vi.fn((key: string, fallback: unknown) => (key === 'COMMISSION_BPS' && extras.commissionBps !== undefined ? extras.commissionBps : fallback)) };
  return {
    service: new PricingService(fareRules as never, travelTime as never, surge as never, config as never),
    fareRules,
    travelTime,
    surge,
  };
}

describe('PricingService.calculateQuote', () => {
  it('matches the documented 10 km car example in Tk (260 solo, 195 shared, 357 ceiling)', async () => {
    const { service } = setup(rule(VehicleType.CAR));
    const solo = await service.calculateQuote(VehicleType.CAR, 10, false);
    const shared = await service.calculateQuote(VehicleType.CAR, 10, true);

    expect(solo).toMatchObject({
      subtotal_bdt: 260,
      shared_fare_bdt: 195,
      brta_ceiling_bdt: 357,
      fare_share_bdt: 260,
      share_discount_percent: 25,
    });
    expect(shared.fare_share_bdt).toBe(195);
  });

  it('charges only the base fare inside the base distance', async () => {
    const { service } = setup(rule(VehicleType.CAR));
    const quote = await service.calculateQuote(VehicleType.CAR, 1.5, false);
    expect(quote.subtotal_bdt).toBe(60);
  });

  it('never charges more than the legal ceiling', async () => {
    const { service } = setup(rule(VehicleType.CAR, { basePaisa: 9000 }));
    const quote = await service.calculateQuote(VehicleType.CAR, 2, false);
    expect(quote.total_fare_bdt).toBe(85);
  });

  it('refuses a shared BIKE ride before looking up the fare', async () => {
    const { service, fareRules } = setup(rule(VehicleType.BIKE));
    await expect(
      service.calculateQuote(VehicleType.BIKE, 5, true),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fareRules.findOne).not.toHaveBeenCalled();
  });

  it('still quotes a solo BIKE ride', async () => {
    const { service } = setup(
      rule(VehicleType.BIKE, { basePaisa: 3000, perKmPaisa: 1200, ceilingBasePaisa: 4000, ceilingPerKmPaisa: 1800 }),
    );
    const quote = await service.calculateQuote(VehicleType.BIKE, 5, false);
    expect(quote.fare_share_bdt).toBe(66);
  });

  it.each([0, -3, Number.NaN])('refuses distance %s', async (distance) => {
    const { service } = setup(rule(VehicleType.CAR));
    await expect(
      service.calculateQuote(VehicleType.CAR, distance, false),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('answers 404 when a vehicle type has no fare rule', async () => {
    const { service } = setup(null);
    await expect(
      service.calculateQuote(VehicleType.CNG, 5, false),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('computeFare (README section 13)', () => {
  const car = rule(VehicleType.CAR, { perMinPaisa: 100 });

  it('adds the per-minute part to base and per km', () => {
    // 6000 + 2500 x 8 km + 100 x 30 min = 29000
    const parts = computeFare(car, { distanceM: 10_000, predictedMinutes: 30, surge: 1, isShared: false });
    expect(parts).toMatchObject({ perMinPartPaisa: 3000, rawPaisa: 29_000, soloPaisa: 29_000, ceilingPaisa: 35_700 });
  });

  it('multiplies by the surge', () => {
    const parts = computeFare(car, { distanceM: 10_000, predictedMinutes: 30, surge: 1.2, isShared: false });
    expect(parts.surgedPaisa).toBe(34_800);
    expect(parts.soloPaisa).toBe(34_800);
  });

  it.each([1.5, 2, 10])('never applies a surge above 1.5 (asked %s)', (asked) => {
    const parts = computeFare(car, { distanceM: 6000, predictedMinutes: 10, surge: asked, isShared: false });
    // raw 6000 + 2500 x 4 + 1000 = 17000; x 1.5 = 25500
    expect(parts.surgedPaisa).toBe(25_500);
  });

  it('treats a surge below 1 as 1', () => {
    const parts = computeFare(car, { distanceM: 6000, predictedMinutes: 10, surge: 0.5, isShared: false });
    expect(parts.surgedPaisa).toBe(17_000);
  });

  it('applies the legal ceiling after the surge', () => {
    const parts = computeFare(car, { distanceM: 10_000, predictedMinutes: 30, surge: 1.5, isShared: false });
    expect(parts.surgedPaisa).toBe(43_500);
    expect(parts.soloPaisa).toBe(35_700);
    expect(parts.farePaisa).toBe(35_700);
  });

  it('takes the share discount off the ceiling-limited fare, and never exceeds the ceiling', () => {
    const parts = computeFare(car, { distanceM: 10_000, predictedMinutes: 30, surge: 1.5, isShared: true });
    expect(parts.sharedPaisa).toBe(Math.round(35_700 * 0.75));
    expect(parts.farePaisa).toBe(parts.sharedPaisa);
    expect(parts.farePaisa).toBeLessThanOrEqual(parts.ceilingPaisa);
  });

  it('keeps the old fare with no per-minute part and no surge (Tk 260 solo, Tk 195 shared)', () => {
    const plain = rule(VehicleType.CAR);
    expect(computeFare(plain, { distanceM: 10_000, predictedMinutes: 99, surge: 1, isShared: false }).farePaisa).toBe(26_000);
    expect(computeFare(plain, { distanceM: 10_000, predictedMinutes: 99, surge: 1, isShared: true }).farePaisa).toBe(19_500);
  });
});

describe('PricingService with traffic time, surge and the commission lock', () => {
  it('puts predicted minutes, the per-minute part, surge and the rule id in the quote and snapshot', async () => {
    const { service, travelTime, surge } = setup(rule(VehicleType.CAR, { perMinPaisa: 100 }), { minutes: 25, surge: 1.25 });
    const price = await service.priceTrip(VehicleType.CAR, 10_000, false, { pickup: { lat: 23.7, lng: 90.4 } });

    expect(travelTime.predictMinutes).toHaveBeenCalledWith(expect.objectContaining({ vehicleType: VehicleType.CAR, routeKm: 10 }));
    expect(surge.surgeFor).toHaveBeenCalledWith(VehicleType.CAR, { lat: 23.7, lng: 90.4 });
    // raw 6000 + 20000 + 2500 = 28500; x 1.25 = 35625; ceiling 35700
    expect(price.farePaisa).toBe(35_625);
    expect(price.snapshot).toMatchObject({
      fareRuleId: 2,
      predictedMinutes: 25,
      perMinPaisa: 100,
      perMinPartPaisa: 2500,
      rawFarePaisa: 28_500,
      surgeMultiplier: 1.25,
      surgeLabel: 'High demand',
      farePaisa: 35_625,
    });

    const quote = await service.calculateQuote(VehicleType.CAR, 10, false);
    expect(quote).toMatchObject({
      predicted_minutes: 25,
      per_min_bdt: 1,
      time_fare_bdt: 25,
      subtotal_bdt: 285,
      surge_multiplier: 1.25,
      surge_label: 'High demand',
      fare_rule_id: 2,
    });
  });

  it('looks up the current version of the rule (effective_to is null)', async () => {
    const { service, fareRules } = setup(rule(VehicleType.CAR));
    await service.priceTrip(VehicleType.CAR, 5000, false);
    const where = fareRules.findOne.mock.calls[0][0].where;
    expect(where.vehicleType).toBe(VehicleType.CAR);
    expect(where).toHaveProperty('effectiveTo');
  });

  it('writes the commission rate in force into the snapshot', async () => {
    const { service } = setup(rule(VehicleType.CAR), { commissionBps: 1200 });
    const price = await service.priceTrip(VehicleType.CAR, 5000, false);
    expect(price.snapshot.commissionBps).toBe(1200);
    expect(service.commissionBps).toBe(1200);
  });

  it('defaults the commission rate to 15%', async () => {
    const { service } = setup(rule(VehicleType.CAR));
    expect(service.commissionBps).toBe(1500);
  });
});
