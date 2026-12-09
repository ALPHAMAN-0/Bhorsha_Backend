import { Module } from '@nestjs/common';
import { CompositeFloodHazardSource, FloodHazardSource, ReportedFloodHazardSource, ZoneRuleHazardSource } from './flood-hazard-source.js';
import { FloodRouteCheck } from './flood-route-check.service.js';
import { RoutePlanner, StraightLineRoutePlanner } from './route-planner.js';
import { ZoneRulesController } from './zone-rules.controller.js';
import { ZoneRulesService } from './zone-rules.service.js';

/**
 * Owns zone_rules (README §15, FR-FL-4) and the flood corridor check (FR-FL-2) that quotes and
 * bookings run.
 *
 * Two ports: FloodHazardSource (where confirmed deep water is; R11's user reports plug in through
 * ReportedFloodHazardSource) and RoutePlanner (the route polyline; a straight line until Barikoi or
 * OSRM is wired in).
 */
@Module({
  controllers: [ZoneRulesController],
  providers: [
    ZoneRulesService,
    ZoneRuleHazardSource,
    ReportedFloodHazardSource,
    { provide: FloodHazardSource, useClass: CompositeFloodHazardSource },
    { provide: RoutePlanner, useClass: StraightLineRoutePlanner },
    FloodRouteCheck,
  ],
  exports: [FloodRouteCheck],
})
export class FloodModule {}
