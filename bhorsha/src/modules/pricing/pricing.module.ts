import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FareRule } from './entities/fare-rule.entity.js';
import { FareRulesController } from './fare-rules.controller.js';
import { FareRulesService } from './fare-rules.service.js';
import { PricingService } from './pricing.service.js';
import { SurgeService } from './surge.service.js';
import {
  DefaultTravelTimeEstimator,
  TravelTimeEstimator,
} from './travel-time.js';

/**
 * Owns fare_rules: the admin's versioned fare rules (GET /fare-rules, GET /fare-rules/history,
 * PATCH /fare-rules/:id) and PricingService, which prices every quote, booking, join request and
 * invite from the rule in force now, the predicted trip time and the surge.
 *
 * TravelTimeEstimator is a port: bind another class here (Barikoi, OSRM) to replace the default
 * speed-and-time-of-day estimate.
 */
@Module({
  imports: [TypeOrmModule.forFeature([FareRule])],
  controllers: [FareRulesController],
  providers: [
    FareRulesService,
    PricingService,
    SurgeService,
    { provide: TravelTimeEstimator, useClass: DefaultTravelTimeEstimator },
  ],
  exports: [PricingService],
})
export class PricingModule {}
