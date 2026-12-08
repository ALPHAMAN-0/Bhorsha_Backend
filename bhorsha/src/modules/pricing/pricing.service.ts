import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { SEAT_CAPACITY, VehicleType } from '../fleet/vehicle-type.js';
import { bpsToPercent, paisaToTk as toTk } from '../../common/money.js';
import { DEFAULT_COMMISSION_BPS } from '../ledger/ledger.service.js';
import { FareRule } from './entities/fare-rule.entity.js';
import { MAX_SURGE, SurgeService } from './surge.service.js';
import { TravelTimeEstimator } from './travel-time.js';

/** All amounts are in Tk (BDT). The database stores paisa; it is converted here (Tk 1 = 100 paisa). */
export interface QuoteResult {
  vehicle_type: VehicleType;
  distance_km: number;
  is_shared: boolean;
  base_fare_bdt: number;
  base_distance_km: number;
  per_km_bdt: number;
  per_min_bdt: number;
  /** Predicted trip time in minutes, from the travel-time estimate (traffic included). */
  predicted_minutes: number;
  /** The per-minute part of the fare: per_min x predicted minutes. */
  time_fare_bdt: number;
  /** base + per km + per minute, before surge and the ceiling. */
  subtotal_bdt: number;
  /** What a shared rider pays: the solo fare less the share discount, never above the ceiling. */
  shared_fare_bdt: number;
  share_discount_percent: number;
  /** 1.0 to 1.5. */
  surge_multiplier: number;
  /** Shown to the rider when surge is above 1.0, otherwise null. */
  surge_label: string | null;
  /** The solo fare after surge, never above the legal ceiling. */
  total_fare_bdt: number;
  /** What this booking costs (solo or shared). */
  fare_share_bdt: number;
  brta_ceiling_bdt: number;
  fare_rule_id: number;
  currency: string;
}

/** A priced trip in paisa, ready to store (locked fare, ceiling and the snapshot that proves them). */
export interface TripPrice {
  rule: FareRule;
  distanceM: number;
  isShared: boolean;
  predictedMinutes: number;
  /** per_min x predicted minutes. */
  perMinPartPaisa: number;
  /** base + per km + per minute: before surge and the ceiling. */
  rawPaisa: number;
  surgeMultiplier: number;
  surgeLabel: string | null;
  /** The solo fare: min(surged, ceiling). */
  soloPaisa: number;
  /** The shared fare: min(solo x (1 - discount), ceiling). */
  sharedPaisa: number;
  ceilingPaisa: number;
  /** min(shared or solo, ceiling): what this passenger pays. */
  farePaisa: number;
  /** Rule, inputs, discount and ceiling used: stored as pricing_snapshot (dispute evidence). */
  snapshot: Record<string, unknown>;
}

export interface PriceOptions {
  /** Where the trip starts: surge is measured around it (the whole city when absent). */
  pickup?: { lat: number | string; lng: number | string };
  /** When the trip starts, for the traffic estimate. Defaults to now. */
  at?: Date;
}

export interface FareParts {
  rawPaisa: number;
  perMinPartPaisa: number;
  surgedPaisa: number;
  ceilingPaisa: number;
  soloPaisa: number;
  sharedPaisa: number;
  farePaisa: number;
}

type FareInputs = Pick<
  FareRule,
  | 'basePaisa'
  | 'perKmPaisa'
  | 'perMinPaisa'
  | 'baseDistanceM'
  | 'ceilingBasePaisa'
  | 'ceilingPerKmPaisa'
  | 'shareDiscountBps'
>;

/**
 * The fare formula (README section 13), in paisa, for a passenger's own route of distanceM metres:
 *   raw     = base + per_km x km beyond the base distance + per_min x predicted minutes
 *   surged  = raw x min(surge, 1.5)
 *   ceiling = ceiling_base + ceiling_per_km x km beyond the base distance (the legal ceiling)
 *   solo    = min(surged, ceiling)
 *   shared  = min(solo x (1 - share_discount), ceiling)
 * Each result is rounded to the nearest paisa. The ceiling has no per-minute part and applies after
 * surge, so a rider never pays above it.
 */
export function computeFare(
  rule: FareInputs,
  input: { distanceM: number; predictedMinutes: number; surge: number; isShared: boolean },
): FareParts {
  const extraM = Math.max(input.distanceM - rule.baseDistanceM, 0);
  const perMinPartPaisa = Math.round(rule.perMinPaisa * input.predictedMinutes);
  const rawPaisa =
    rule.basePaisa + Math.round((rule.perKmPaisa * extraM) / 1000) + perMinPartPaisa;
  const surge = Math.min(Math.max(input.surge, 1), MAX_SURGE);
  const surgedPaisa = Math.round(rawPaisa * surge);
  const ceilingPaisa =
    rule.ceilingBasePaisa + Math.round((rule.ceilingPerKmPaisa * extraM) / 1000);
  const soloPaisa = Math.min(surgedPaisa, ceilingPaisa);
  const sharedPaisa = Math.min(
    Math.round((soloPaisa * (10000 - rule.shareDiscountBps)) / 10000),
    ceilingPaisa,
  );
  return {
    rawPaisa,
    perMinPartPaisa,
    surgedPaisa,
    ceilingPaisa,
    soloPaisa,
    sharedPaisa,
    farePaisa: input.isShared ? sharedPaisa : soloPaisa,
  };
}

@Injectable()
export class PricingService {
  /** The platform commission rate in force now. It is written into each booking so a later change can't touch it. */
  readonly commissionBps: number;

  constructor(
    @InjectRepository(FareRule)
    private readonly fareRuleRepo: Repository<FareRule>,
    private readonly travelTime: TravelTimeEstimator,
    private readonly surge: SurgeService,
    config: ConfigService,
  ) {
    this.commissionBps = Number(config.get('COMMISSION_BPS', DEFAULT_COMMISSION_BPS));
  }

  /** The fare rule in force now for a vehicle type: the current version (effective_to is null). */
  async currentRule(vehicleType: VehicleType): Promise<FareRule> {
    const rule = await this.fareRuleRepo.findOne({
      where: { vehicleType, effectiveTo: IsNull() },
    });
    if (!rule) {
      throw new NotFoundException(`No fare rule for vehicle type ${vehicleType}`);
    }
    return rule;
  }

  /**
   * Prices a trip with the formula in computeFare, using the fare rule in force now, the predicted
   * trip time and the surge at the pickup.
   */
  async priceTrip(
    vehicleType: VehicleType,
    distanceM: number,
    isShared: boolean,
    options: PriceOptions = {},
  ): Promise<TripPrice> {
    if (!Number.isFinite(distanceM) || distanceM <= 0) {
      throw new BadRequestException('distance_km must be a positive number');
    }
    // A one-seat vehicle (BIKE) is never shared: the database's ck_rides_bike_solo refuses it too.
    if (isShared && SEAT_CAPACITY[vehicleType] < 2) {
      throw new BadRequestException(
        `A ${vehicleType} ride can't be shared: it has room for only one rider`,
      );
    }

    const rule = await this.currentRule(vehicleType);
    const predictedMinutes = await this.travelTime.predictMinutes({
      vehicleType,
      routeKm: distanceM / 1000,
      at: options.at,
    });
    const surge = await this.surge.surgeFor(vehicleType, options.pickup);
    const parts = computeFare(rule, {
      distanceM,
      predictedMinutes,
      surge: surge.multiplier,
      isShared,
    });

    return {
      rule,
      distanceM,
      isShared,
      predictedMinutes,
      perMinPartPaisa: parts.perMinPartPaisa,
      rawPaisa: parts.rawPaisa,
      surgeMultiplier: surge.multiplier,
      surgeLabel: surge.label,
      soloPaisa: parts.soloPaisa,
      sharedPaisa: parts.sharedPaisa,
      ceilingPaisa: parts.ceilingPaisa,
      farePaisa: parts.farePaisa,
      snapshot: {
        shared: isShared,
        vehicleType,
        distanceM,
        fareRuleId: rule.id,
        basePaisa: rule.basePaisa,
        perKmPaisa: rule.perKmPaisa,
        perMinPaisa: rule.perMinPaisa,
        baseDistanceM: rule.baseDistanceM,
        shareDiscountBps: rule.shareDiscountBps,
        ceilingBasePaisa: rule.ceilingBasePaisa,
        ceilingPerKmPaisa: rule.ceilingPerKmPaisa,
        predictedMinutes,
        perMinPartPaisa: parts.perMinPartPaisa,
        rawFarePaisa: parts.rawPaisa,
        surgeMultiplier: surge.multiplier,
        surgeLabel: surge.label,
        soloFarePaisa: parts.soloPaisa,
        ceilingPaisa: parts.ceilingPaisa,
        farePaisa: parts.farePaisa,
        commissionBps: this.commissionBps,
      },
    };
  }

  /** The same price as priceTrip, shown in Tk for GET /rides/quote. */
  async calculateQuote(
    vehicleType: VehicleType,
    distanceKm: number,
    isShared: boolean = false,
    options: PriceOptions = {},
  ): Promise<QuoteResult> {
    if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
      throw new BadRequestException('distance_km must be a positive number');
    }
    const price = await this.priceTrip(
      vehicleType,
      Math.round(distanceKm * 1000),
      isShared,
      options,
    );
    const { rule } = price;

    return {
      vehicle_type: vehicleType,
      distance_km: distanceKm,
      is_shared: isShared,
      base_fare_bdt: toTk(rule.basePaisa),
      base_distance_km: rule.baseDistanceM / 1000,
      per_km_bdt: toTk(rule.perKmPaisa),
      per_min_bdt: toTk(rule.perMinPaisa),
      predicted_minutes: price.predictedMinutes,
      time_fare_bdt: toTk(price.perMinPartPaisa),
      subtotal_bdt: toTk(price.rawPaisa),
      shared_fare_bdt: toTk(price.sharedPaisa),
      share_discount_percent: bpsToPercent(rule.shareDiscountBps),
      surge_multiplier: price.surgeMultiplier,
      surge_label: price.surgeLabel,
      total_fare_bdt: toTk(price.soloPaisa),
      fare_share_bdt: toTk(price.farePaisa),
      brta_ceiling_bdt: toTk(price.ceilingPaisa),
      fare_rule_id: rule.id,
      currency: 'BDT',
    };
  }
}
