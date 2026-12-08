import type { ConfigService } from '@nestjs/config';
import {
  CancellationPolicy,
  decideCancellationFee,
  etaSeconds,
  type FeeFacts,
  FeeWaiver,
} from './cancellation-policy.js';

const policy = { freeWindowSeconds: 120, etaGrowthSeconds: 300 };
const acceptedAt = new Date('2026-12-08T10:00:00Z');
const after = (seconds: number) => new Date(acceptedAt.getTime() + seconds * 1000);

function facts(over: Partial<FeeFacts> = {}): FeeFacts {
  return {
    feePaisa: 3000,
    acceptedAt,
    seatCreatedAt: new Date('2026-12-08T09:58:00Z'),
    now: after(121),
    acceptedEtaSeconds: 180,
    currentEtaSeconds: 200,
    ...over,
  };
}

describe('decideCancellationFee', () => {
  it('is free while no driver has accepted', () => {
    const decision = decideCancellationFee(facts({ acceptedAt: null, now: after(9999) }), policy);

    expect(decision).toMatchObject({ feePaisa: 0, waivedReason: FeeWaiver.NO_DRIVER_YET, freeUntil: null });
  });

  it('is free within 2 minutes of the accept, and at exactly 2 minutes', () => {
    expect(decideCancellationFee(facts({ now: after(30) }), policy)).toMatchObject({
      feePaisa: 0,
      waivedReason: FeeWaiver.WITHIN_FREE_WINDOW,
      freeUntil: after(120),
    });
    expect(decideCancellationFee(facts({ now: after(120) }), policy).waivedReason).toBe(
      FeeWaiver.WITHIN_FREE_WINDOW,
    );
  });

  it('charges the fee once the 2 minutes have passed', () => {
    const decision = decideCancellationFee(facts({ now: after(121) }), policy);

    expect(decision).toMatchObject({ feePaisa: 3000, waivedReason: null, etaGrowthSeconds: 20 });
  });

  it('is free when the ETA grew by 5 minutes or more, even after the window', () => {
    const grew = decideCancellationFee(facts({ acceptedEtaSeconds: 100, currentEtaSeconds: 400 }), policy);
    const almost = decideCancellationFee(facts({ acceptedEtaSeconds: 100, currentEtaSeconds: 399 }), policy);

    expect(grew).toMatchObject({ feePaisa: 0, waivedReason: FeeWaiver.DRIVER_ETA_GREW, etaGrowthSeconds: 300 });
    expect(almost).toMatchObject({ feePaisa: 3000, waivedReason: null });
  });

  it('charges when an ETA is unknown: the rule cannot be shown', () => {
    expect(decideCancellationFee(facts({ acceptedEtaSeconds: null }), policy).feePaisa).toBe(3000);
    expect(decideCancellationFee(facts({ currentEtaSeconds: null }), policy).feePaisa).toBe(3000);
  });

  it('is free when no fee is configured', () => {
    expect(decideCancellationFee(facts({ feePaisa: 0 }), policy)).toMatchObject({
      feePaisa: 0,
      waivedReason: FeeWaiver.FEE_NOT_CONFIGURED,
    });
  });

  it('gives a rider who joined an accepted shared ride a window from their own booking', () => {
    const joined = facts({ seatCreatedAt: after(600), now: after(660) });

    expect(decideCancellationFee(joined, policy).waivedReason).toBe(FeeWaiver.WITHIN_FREE_WINDOW);
    expect(decideCancellationFee({ ...joined, now: after(721) }, policy).feePaisa).toBe(3000);
  });
});

describe('CancellationPolicy', () => {
  const policyOf = (env: Record<string, string>) =>
    new CancellationPolicy({ get: (key: string) => env[key] } as unknown as ConfigService);

  it('has safe defaults: Tk 30, 2 minutes, 5 minutes, 20 km/h', () => {
    const defaults = policyOf({});

    expect(defaults.feePaisa('CAR')).toBe(3000);
    expect(defaults.freeWindowSeconds).toBe(120);
    expect(defaults.etaGrowthSeconds).toBe(300);
    expect(defaults.speedKmh).toBe(20);
  });

  it('takes the fee per vehicle type when one is set, else the common fee', () => {
    const custom = policyOf({ CANCELLATION_FEE_TK: '40', CANCELLATION_FEE_TK_BIKE: '15.5' });

    expect(custom.feePaisa('BIKE')).toBe(1550);
    expect(custom.feePaisa('CAR')).toBe(4000);
    expect(policyOf({ CANCELLATION_FEE_TK: '0' }).feePaisa('CNG')).toBe(0);
  });

  it('estimates the pickup ETA from the straight line at the average speed', () => {
    const custom = policyOf({ PICKUP_ETA_SPEED_KMH: '36' }); // 10 m/s

    const eta = custom.pickupEtaSeconds({ lat: 23.78, lng: 90.4 }, { lat: 23.79, lng: 90.4 });

    expect(eta).toBeGreaterThan(105);
    expect(eta).toBeLessThan(115); // about 1.11 km
    expect(etaSeconds(1000, 36)).toBe(100);
    expect(etaSeconds(0, 36)).toBe(0);
  });
});
