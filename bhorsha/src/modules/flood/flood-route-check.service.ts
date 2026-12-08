import { Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VehicleType } from '../fleet/vehicle-type.js';
import { type FloodHazard, FloodHazardSource } from './flood-hazard-source.js';
import { type GeoPoint, routeToAreaMeters } from './geometry.js';
import { RoutePlanner } from './route-planner.js';
import { rowArea, ZoneRuleKind } from './zone-rule.js';
import { ZoneRulesService } from './zone-rules.service.js';

export const DEFAULT_CORRIDOR_METERS = 50;

/** Which vehicle types a route allows, and why each blocked one does not. */
export interface RouteAvailability {
  /** False when the route could not be checked (a quote without a drop-off): everything is offered. */
  checked: boolean;
  offered: VehicleType[];
  blocked: Partial<Record<VehicleType, string>>;
}

/**
 * FR-FL-2 and FR-FL-4: a vehicle type is not offered on a route that passes within the corridor
 * (50 m) of confirmed deep water that bans it, or that crosses an active DIRECTIVE zone rule banning
 * it. Car and CNG stay available unless a rule bans them too.
 */
@Injectable()
export class FloodRouteCheck {
  private readonly logger = new Logger(FloodRouteCheck.name);
  readonly corridorMeters: number;

  constructor(
    private readonly hazards: FloodHazardSource,
    private readonly zoneRules: ZoneRulesService,
    private readonly planner: RoutePlanner,
    config: ConfigService,
  ) {
    const meters = Number(config.get('FLOOD_CORRIDOR_METERS', DEFAULT_CORRIDOR_METERS));
    this.corridorMeters = Number.isFinite(meters) && meters >= 0 ? meters : DEFAULT_CORRIDOR_METERS;
  }

  /** The vehicle types offered on the route from `from` to `to` right now. */
  async availability(from: GeoPoint, to: GeoPoint, at: Date = new Date()): Promise<RouteAvailability> {
    const route = await this.planner.plan(from, to);
    const blocked: Partial<Record<VehicleType, string>> = {};
    const block = (types: VehicleType[], reason: string) => {
      for (const type of types) {
        blocked[type] ??= reason;
      }
    };

    const hazards: FloodHazard[] = await this.hazards.confirmedHazards(at);
    for (const hazard of hazards) {
      if (routeToAreaMeters(route, hazard.area) <= this.corridorMeters) {
        block(hazard.bans, `Deep water reported on the route near ${hazard.description}`);
      }
    }
    for (const row of await this.zoneRules.activeRows(ZoneRuleKind.DIRECTIVE, at)) {
      if (routeToAreaMeters(route, rowArea(row)) <= 0) {
        block(row.banned_vehicle_types, row.reason);
      }
    }
    return {
      checked: true,
      offered: Object.values(VehicleType).filter((type) => !(type in blocked)),
      blocked,
    };
  }

  /** Throws 422 with the reason when `vehicleType` is not offered on the route. */
  async assertOffered(vehicleType: VehicleType, from: GeoPoint, to: GeoPoint): Promise<void> {
    const { blocked } = await this.availability(from, to);
    const reason = blocked[vehicleType];
    if (reason) {
      this.logger.log(`Refused a ${vehicleType} booking: ${reason}`);
      throw new UnprocessableEntityException(reason);
    }
  }
}
