import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { tkToPaisa } from '../../common/money.js';
import { VehicleType } from '../fleet/vehicle-type.js';
import { type Point, straightLineMeters } from './trip-views.js';

/** Defaults (README §11): free for 2 minutes, or when the driver's ETA grew by 5 minutes. */
export const DEFAULT_FREE_WINDOW_SECONDS = 120;
export const DEFAULT_ETA_GROWTH_SECONDS = 300;
export const DEFAULT_FEE_TK = 30;
/** Average speed behind the straight-line pickup ETA: a Dhaka rickshaw-and-traffic pace. */
export const DEFAULT_ETA_SPEED_KMH = 20;

/** Why a cancelled seat paid no fee (stored in ride_passengers.cancel_fee_waived_reason). */
export enum FeeWaiver {
  NO_DRIVER_YET = 'NO_DRIVER_YET',
  WITHIN_FREE_WINDOW = 'WITHIN_FREE_WINDOW',
  DRIVER_ETA_GREW = 'DRIVER_ETA_GREW',
  FEE_NOT_CONFIGURED = 'FEE_NOT_CONFIGURED',
}

/** What the fee check found. A fee is charged when waivedReason is null and feePaisa above 0. */
export interface FeeDecision {
  feePaisa: number;
  waivedReason: FeeWaiver | null;
  /** When the free window ends; null while no driver has accepted. */
  freeUntil: Date | null;
  /** The driver's pickup ETA now minus at accept, in seconds; null when either is unknown. */
  etaGrowthSeconds: number | null;
}

export interface FeeFacts {
  /** The fee for this ride's vehicle type, in paisa. */
  feePaisa: number;
  /** When a driver accepted the ride; null while none has. */
  acceptedAt: Date | null;
  /** When the seat was booked: a rider who joins an accepted ride gets the window from then. */
  seatCreatedAt: Date;
  now: Date;
  acceptedEtaSeconds: number | null;
  currentEtaSeconds: number | null;
}

export interface PolicyNumbers {
  freeWindowSeconds: number;
  etaGrowthSeconds: number;
}

/**
 * The cancellation rule (README §11), pure so it can be tested without a database. In order:
 * no driver yet, no fee configured, within the free window, the driver's ETA grew by the
 * threshold or more: free. Otherwise the fee is charged.
 */
export function decideCancellationFee(facts: FeeFacts, policy: PolicyNumbers): FeeDecision {
  const growth =
    facts.acceptedEtaSeconds !== null && facts.currentEtaSeconds !== null
      ? facts.currentEtaSeconds - facts.acceptedEtaSeconds
      : null;
  if (facts.acceptedAt === null) {
    return { feePaisa: 0, waivedReason: FeeWaiver.NO_DRIVER_YET, freeUntil: null, etaGrowthSeconds: growth };
  }
  const start = Math.max(facts.acceptedAt.getTime(), facts.seatCreatedAt.getTime());
  const freeUntil = new Date(start + policy.freeWindowSeconds * 1000);
  const waived = (waivedReason: FeeWaiver): FeeDecision => ({
    feePaisa: 0,
    waivedReason,
    freeUntil,
    etaGrowthSeconds: growth,
  });
  if (facts.feePaisa <= 0) {
    return waived(FeeWaiver.FEE_NOT_CONFIGURED);
  }
  if (facts.now.getTime() <= freeUntil.getTime()) {
    return waived(FeeWaiver.WITHIN_FREE_WINDOW);
  }
  if (growth !== null && growth >= policy.etaGrowthSeconds) {
    return waived(FeeWaiver.DRIVER_ETA_GREW);
  }
  return { feePaisa: facts.feePaisa, waivedReason: null, freeUntil, etaGrowthSeconds: growth };
}

/** Seconds to drive `meters` at `speedKmh`, rounded up to a whole second. */
export function etaSeconds(meters: number, speedKmh: number): number {
  return Math.ceil(meters / ((speedKmh * 1000) / 3600));
}

/**
 * The cancellation settings from the environment (validated in config/env.validation.ts):
 * CANCEL_FREE_WINDOW_SECONDS, CANCEL_ETA_GROWTH_SECONDS, CANCELLATION_FEE_TK (all vehicles) with
 * CANCELLATION_FEE_TK_BIKE / _CAR / _CNG overriding it, and PICKUP_ETA_SPEED_KMH.
 */
@Injectable()
export class CancellationPolicy implements PolicyNumbers {
  readonly freeWindowSeconds: number;
  readonly etaGrowthSeconds: number;
  readonly speedKmh: number;
  private readonly defaultFeePaisa: number;
  private readonly feeByType = new Map<string, number>();

  constructor(config: ConfigService) {
    const number = (key: string, fallback: number) => {
      const value = config.get<string | number>(key);
      return value === undefined || value === '' ? fallback : Number(value);
    };
    this.freeWindowSeconds = number('CANCEL_FREE_WINDOW_SECONDS', DEFAULT_FREE_WINDOW_SECONDS);
    this.etaGrowthSeconds = number('CANCEL_ETA_GROWTH_SECONDS', DEFAULT_ETA_GROWTH_SECONDS);
    this.speedKmh = number('PICKUP_ETA_SPEED_KMH', DEFAULT_ETA_SPEED_KMH);
    this.defaultFeePaisa = tkToPaisa(number('CANCELLATION_FEE_TK', DEFAULT_FEE_TK));
    for (const type of Object.values(VehicleType)) {
      const own = config.get<string | number>(`CANCELLATION_FEE_TK_${type}`);
      if (own !== undefined && own !== '') {
        this.feeByType.set(type, tkToPaisa(Number(own)));
      }
    }
  }

  /** The fee for a vehicle type, in paisa. */
  feePaisa(vehicleType: string): number {
    return this.feeByType.get(vehicleType) ?? this.defaultFeePaisa;
  }

  /** The straight-line pickup ETA from the driver's position. */
  pickupEtaSeconds(driver: Point, pickup: Point): number {
    return etaSeconds(straightLineMeters(driver, pickup), this.speedKmh);
  }
}
