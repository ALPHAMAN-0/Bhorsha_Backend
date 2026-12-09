import type { ConfigService } from '@nestjs/config';
import { DispatchSettings } from './dispatch-settings.js';

const settings = (env: Record<string, string> = {}) =>
  new DispatchSettings({ get: (key: string) => env[key] } as unknown as ConfigService);

describe('DispatchSettings', () => {
  it('defaults to README §11: on, 12 s offers, 3 one by one then a wave of 3, 3 km widening to 5 km', () => {
    const s = settings();
    expect(s).toMatchObject({
      enabled: true,
      offerSeconds: 12,
      sequentialOffers: 3,
      waveSize: 3,
      radiusKm: 3,
      wideRadiusKm: 5,
      minNearby: 5,
      candidateLimit: 15,
      etaSpeedKmh: 20,
    });
  });

  it('is switched off only by DISPATCH_ENABLED=false', () => {
    expect(settings({ DISPATCH_ENABLED: 'false' }).enabled).toBe(false);
    expect(settings({ DISPATCH_ENABLED: 'FALSE ' }).enabled).toBe(false);
    expect(settings({ DISPATCH_ENABLED: 'true' }).enabled).toBe(true);
    expect(settings({ DISPATCH_ENABLED: '' }).enabled).toBe(true);
  });

  it('reads the numbers from the environment and never lets the wide radius be smaller', () => {
    const s = settings({
      DISPATCH_OFFER_SECONDS: '20',
      DISPATCH_SEQUENTIAL_OFFERS: '2',
      DISPATCH_WAVE_SIZE: '4',
      DISPATCH_RADIUS_KM: '6',
      DISPATCH_WIDE_RADIUS_KM: '4',
      PICKUP_ETA_SPEED_KMH: '30',
    });
    expect(s).toMatchObject({ offerSeconds: 20, sequentialOffers: 2, waveSize: 4, radiusKm: 6, wideRadiusKm: 6, etaSpeedKmh: 30 });
  });

  it('stops a run that takes far longer than its offers can', () => {
    expect(settings().maxRunSeconds).toBe((3 + 1) * 12 * 2 + 60);
  });
});
