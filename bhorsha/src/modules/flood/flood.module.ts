import { Module } from '@nestjs/common';
import { CompositeFloodHazardSource, FloodHazardSource, ReportedFloodHazardSource, ZoneRuleHazardSource } from './flood-hazard-source.js';
import { FloodReportsController } from './flood-reports.controller.js';
import { FloodReportsService } from './flood-reports.service.js';
import { FloodRouteCheck } from './flood-route-check.service.js';
import { RoutePlanner, StraightLineRoutePlanner } from './route-planner.js';
import { ZoneRulesController } from './zone-rules.controller.js';
import { ZoneRulesService } from './zone-rules.service.js';

/**
 * Owns zone_rules (README §15, FR-FL-4), the riders' and drivers' flood_reports and flood_votes
 * (R11, FR-FL-1/3) and the flood corridor check (FR-FL-2) that quotes and bookings run.
 *
 * Two ports: FloodHazardSource (where confirmed deep water is: active DEEP_WATER zone rules and
 * confirmed flood reports, through ReportedFloodHazardSource) and RoutePlanner (the route polyline; a straight line until Barikoi or
 * OSRM is wired in).
 */
@Module({
  controllers: [ZoneRulesController, FloodReportsController],
  providers: [
    ZoneRulesService,
    FloodReportsService,
    ZoneRuleHazardSource,
    ReportedFloodHazardSource,
    { provide: FloodHazardSource, useClass: CompositeFloodHazardSource },
    { provide: RoutePlanner, useClass: StraightLineRoutePlanner },
    FloodRouteCheck,
  ],
  exports: [FloodRouteCheck],
})
export class FloodModule {}
