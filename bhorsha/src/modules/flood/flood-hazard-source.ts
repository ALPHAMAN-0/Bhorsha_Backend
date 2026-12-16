import { Injectable } from '@nestjs/common';
import { VehicleType } from '../fleet/vehicle-type.js';
import type { Area } from './geometry.js';
import { DEFAULT_DEEP_WATER_BANS, rowArea, ZoneRuleKind } from './zone-rule.js';
import { toFloodHazard } from './flood-report.js';
import { FloodReportsService } from './flood-reports.service.js';
import { ZoneRulesService } from './zone-rules.service.js';

/** A confirmed, unexpired deep-water spot (or area) that a route may pass. */
export interface FloodHazard {
  /** Where it came from, for logs: 'zone-rule:12', 'report:7'. */
  source: string;
  area: Area;
  /** The vehicle types not to offer on a route that passes it. */
  bans: VehicleType[];
  /** Shown to the rider: where the water is. */
  description: string;
}

/**
 * The port for "where is confirmed deep water right now" (FR-FL-2). Implementations return only
 * confirmed and unexpired hazards: expiry is the source's job, enforced when it is asked.
 * FloodHazardSource is bound in FloodModule to CompositeFloodHazardSource.
 */
export abstract class FloodHazardSource {
  abstract confirmedHazards(at?: Date): Promise<FloodHazard[]>;
}

/** The default source: active DEEP_WATER zone rules, made by Admin / Support. */
@Injectable()
export class ZoneRuleHazardSource extends FloodHazardSource {
  constructor(private readonly zoneRules: ZoneRulesService) {
    super();
  }

  async confirmedHazards(at: Date = new Date()): Promise<FloodHazard[]> {
    const rows = await this.zoneRules.activeRows(ZoneRuleKind.DEEP_WATER, at);
    return rows.map((row) => ({
      source: `zone-rule:${row.id}`,
      area: rowArea(row),
      bans: row.banned_vehicle_types.length > 0 ? row.banned_vehicle_types : DEFAULT_DEEP_WATER_BANS,
      description: row.reason,
    }));
  }
}

/**
 * The second source, the riders' and drivers' flood reports (R11, README §15 "Confirmation rule"):
 * reports confirmed by 3 people within their first hour net of denials, or by one trusted driver,
 * not removed and not older than 3 hours. Each bans bikes within the corridor of its point.
 */
@Injectable()
export class ReportedFloodHazardSource extends FloodHazardSource {
  constructor(private readonly reports: FloodReportsService) {
    super();
  }

  async confirmedHazards(at: Date = new Date()): Promise<FloodHazard[]> {
    return (await this.reports.confirmedAt(at)).map(toFloodHazard);
  }
}

/** Every confirmed hazard from every source. This is what FloodHazardSource is bound to. */
@Injectable()
export class CompositeFloodHazardSource extends FloodHazardSource {
  private readonly sources: FloodHazardSource[];

  constructor(zoneRules: ZoneRuleHazardSource, reports: ReportedFloodHazardSource) {
    super();
    this.sources = [zoneRules, reports];
  }

  async confirmedHazards(at?: Date): Promise<FloodHazard[]> {
    return (await Promise.all(this.sources.map((s) => s.confirmedHazards(at)))).flat();
  }
}
