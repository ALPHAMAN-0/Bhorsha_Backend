import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FloodModule } from '../flood/flood.module.js';
import { FleetModule } from '../fleet/fleet.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { TripsModule } from '../trips/trips.module.js';
import { JoinRequest } from './entities/join-request.entity.js';
import { JoinRequestsController } from './join-requests.controller.js';
import { JoinRequestsService } from './join-requests.service.js';
import { RideInvitesController } from './ride-invites.controller.js';
import { RideInvitesService } from './ride-invites.service.js';
import { RouteOffersController } from './route-offers.controller.js';
import { RouteOffersService } from './route-offers.service.js';
import { SharePromptsController } from './share-prompts.controller.js';
import { SharePromptsService } from './share-prompts.service.js';
import { SharedMatchingService } from './shared-matching.service.js';

/**
 * Owns route_offers, join_requests and share_prompts: the driver's "going this way" offers and
 * invites, the rider's join requests, the seat transaction that turns an accepted request into a
 * seat, the driver's question to a solo rider to open the ride for sharing (R9), and the matcher
 * that offers a waiting Share booking to a ride already under way (R10).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([JoinRequest]),
    FleetModule, // only an online driver offers a route or invites a rider
    PricingModule, // the shared fare quoted on a join request or an invite
    FloodModule, // a join request is refused when its vehicle type is banned on the route (S12)
    TripsModule, // the seat transaction writes rides and ride_passengers through RidesService
  ],
  controllers: [RouteOffersController, RideInvitesController, JoinRequestsController, SharePromptsController],
  providers: [RouteOffersService, RideInvitesService, JoinRequestsService, SharePromptsService, SharedMatchingService],
})
export class SharingModule {}
