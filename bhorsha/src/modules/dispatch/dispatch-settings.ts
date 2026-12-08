import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DEFAULT_ETA_SPEED_KMH } from '../trips/cancellation-policy.js';

export const DEFAULT_OFFER_SECONDS = 12;
export const DEFAULT_SEQUENTIAL_OFFERS = 3;
export const DEFAULT_WAVE_SIZE = 3;
export const DEFAULT_RADIUS_KM = 3;
export const DEFAULT_WIDE_RADIUS_KM = 5;
/** Fewer eligible drivers than this inside the radius widens the search. */
export const DEFAULT_MIN_NEARBY = 5;
/** The nearest drivers the live store is asked for. */
export const DEFAULT_CANDIDATE_LIMIT = 15;

/**
 * The dispatch settings from the environment (validated in config/env.validation.ts):
 * DISPATCH_ENABLED, DISPATCH_OFFER_SECONDS, DISPATCH_SEQUENTIAL_OFFERS, DISPATCH_WAVE_SIZE,
 * DISPATCH_RADIUS_KM, DISPATCH_WIDE_RADIUS_KM; the pickup ETA speed is PICKUP_ETA_SPEED_KMH (S13).
 */
@Injectable()
export class DispatchSettings {
  readonly enabled: boolean;
  readonly offerSeconds: number;
  readonly sequentialOffers: number;
  readonly waveSize: number;
  readonly radiusKm: number;
  readonly wideRadiusKm: number;
  readonly minNearby = DEFAULT_MIN_NEARBY;
  readonly candidateLimit = DEFAULT_CANDIDATE_LIMIT;
  readonly etaSpeedKmh: number;

  constructor(config: ConfigService) {
    const number = (key: string, fallback: number) => {
      const value = config.get<string | number>(key);
      return value === undefined || value === '' ? fallback : Number(value);
    };
    this.enabled = String(config.get('DISPATCH_ENABLED') ?? 'true').trim().toLowerCase() !== 'false';
    this.offerSeconds = number('DISPATCH_OFFER_SECONDS', DEFAULT_OFFER_SECONDS);
    this.sequentialOffers = number('DISPATCH_SEQUENTIAL_OFFERS', DEFAULT_SEQUENTIAL_OFFERS);
    this.waveSize = number('DISPATCH_WAVE_SIZE', DEFAULT_WAVE_SIZE);
    this.radiusKm = number('DISPATCH_RADIUS_KM', DEFAULT_RADIUS_KM);
    this.wideRadiusKm = Math.max(this.radiusKm, number('DISPATCH_WIDE_RADIUS_KM', DEFAULT_WIDE_RADIUS_KM));
    this.etaSpeedKmh = number('PICKUP_ETA_SPEED_KMH', DEFAULT_ETA_SPEED_KMH);
  }

  /** The longest a run may take before it gives up, whatever happens: every offer waits out its time, plus slack. */
  get maxRunSeconds(): number {
    return (this.sequentialOffers + 1) * this.offerSeconds * 2 + 60;
  }
}
