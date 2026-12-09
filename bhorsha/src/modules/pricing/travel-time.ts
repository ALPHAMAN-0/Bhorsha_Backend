import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VehicleType } from '../fleet/vehicle-type.js';
import {
  DEFAULT_PEAK_HOURS,
  type HourRange,
  parsePeakHours,
} from './peak-hours.js';

export interface TravelTimeQuery {
  vehicleType: VehicleType;
  routeKm: number;
  /** When the trip would start; defaults to now. */
  at?: Date;
}

/**
 * The port for "how many minutes will this trip take" (FR-PR-1). There is no map provider yet, so
 * DefaultTravelTimeEstimator is bound to it. Barikoi or OSRM can replace the binding in
 * PricingModule without touching the pricing code.
 */
export abstract class TravelTimeEstimator {
  abstract predictMinutes(query: TravelTimeQuery): number | Promise<number>;
}

const DHAKA_UTC_OFFSET_HOURS = 6;
/** Free-flow speeds in km/h when the TRAVEL_SPEED_KMH_* settings are not set. */
const DEFAULT_SPEED_KMH: Record<VehicleType, number> = {
  [VehicleType.BIKE]: 30,
  [VehicleType.CAR]: 30,
  [VehicleType.CNG]: 22,
};
const DEFAULT_PEAK_FACTOR = 1.6;

/** The hour of day (0 to 23) in Dhaka. Bangladesh has no daylight saving time, so it is UTC+6 all year. */
export function dhakaHour(at: Date): number {
  return (at.getUTCHours() + DHAKA_UTC_OFFSET_HOURS) % 24;
}

/**
 * Predicted minutes = route km / free-flow speed of the vehicle type x a time-of-day traffic factor
 * (the peak factor in rush hours, 1 otherwise), rounded up to a whole minute, at least 1.
 */
@Injectable()
export class DefaultTravelTimeEstimator extends TravelTimeEstimator {
  private readonly speeds: Record<VehicleType, number>;
  private readonly peakFactor: number;
  private readonly peakHours: HourRange[];

  constructor(config: ConfigService) {
    super();
    this.speeds = {
      [VehicleType.BIKE]: Number(
        config.get('TRAVEL_SPEED_KMH_BIKE', DEFAULT_SPEED_KMH.BIKE),
      ),
      [VehicleType.CAR]: Number(
        config.get('TRAVEL_SPEED_KMH_CAR', DEFAULT_SPEED_KMH.CAR),
      ),
      [VehicleType.CNG]: Number(
        config.get('TRAVEL_SPEED_KMH_CNG', DEFAULT_SPEED_KMH.CNG),
      ),
    };
    this.peakFactor = Number(
      config.get('TRAFFIC_PEAK_FACTOR', DEFAULT_PEAK_FACTOR),
    );
    this.peakHours = parsePeakHours(
      config.get('TRAFFIC_PEAK_HOURS', DEFAULT_PEAK_HOURS),
    ) ?? parsePeakHours(DEFAULT_PEAK_HOURS)!;
  }

  /** 1 outside the rush hours, the peak factor inside them. */
  trafficFactor(at: Date): number {
    const hour = dhakaHour(at);
    const inPeak = this.peakHours.some(
      (range) => hour >= range.from && hour < range.to,
    );
    return inPeak ? this.peakFactor : 1;
  }

  predictMinutes({ vehicleType, routeKm, at = new Date() }: TravelTimeQuery): number {
    const freeFlowMinutes = (routeKm / this.speeds[vehicleType]) * 60;
    return Math.max(1, Math.ceil(freeFlowMinutes * this.trafficFactor(at) - 1e-9));
  }
}
