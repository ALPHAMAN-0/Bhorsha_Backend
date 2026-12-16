import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FloodModule } from '../flood/flood.module.js';
import { DispatchModule } from '../dispatch/dispatch.module.js';
import { FleetModule } from '../fleet/fleet.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { NotifyModule } from '../notify/notify.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CancellationFeeService } from './cancellation-fee.service.js';
import { CancellationPolicy } from './cancellation-policy.js';
import { DriverRidesController } from './driver-rides.controller.js';
import { DriverRidesService } from './driver-rides.service.js';
import { HandoverController } from './handover.controller.js';
import { HandoverService } from './handover.service.js';
import { RideChatController } from './ride-chat.controller.js';
import { RideChatService } from './ride-chat.service.js';
import { WomenOnlyController } from './women-only.controller.js';
import { WomenOnlyService } from './women-only.service.js';
import { Rating } from './entities/rating.entity.js';
import { RidePassenger } from './entities/ride-passenger.entity.js';
import { Ride } from './entities/ride.entity.js';
import { RatingsController } from './ratings.controller.js';
import { RatingsService } from './ratings.service.js';
import { RidesController } from './rides.controller.js';
import { RidesService } from './rides.service.js';
import { SeatRefundService } from './seat-refund.service.js';
import { TripReceiptService } from './trip-receipt.service.js';

/**
 * Owns rides, ride_passengers and ratings: the ride state machine from both
 * sides (the rider books and cancels; the driver accepts, arrives, picks up and
 * drops off), ratings, the receipt email after each drop-off, the breakdown handover (R13) and
 * the rider-driver chat (R14).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Ride, RidePassenger, Rating]),
    FleetModule, // the driver's profile and vehicle types
    PricingModule, // fares for quotes and bookings
    FloodModule, // the flood corridor check (S12)
    NotifyModule, // the receipt email
    LedgerModule, // each fare is settled in the drop-off's transaction
    DispatchModule, // offers a booked ride to nearby drivers; accept needs an open offer (S10)
  ],
  // DriverRidesController first: GET /rides/open must be registered before GET /rides/:id.
  controllers: [DriverRidesController, RidesController, RatingsController, HandoverController, RideChatController, WomenOnlyController],
  providers: [
    RidesService,
    DriverRidesService,
    RatingsService,
    TripReceiptService,
    SeatRefundService,
    CancellationPolicy, // the cancellation fee settings (S13)
    CancellationFeeService,
    HandoverService, // R13: breakdown handover and its 10-minute timeout
    RideChatService, // R14: rider-driver chat with masked contact
    WomenOnlyService, // R16: women-only sharing, off until the policy review
  ],
  // Sharing's seat transaction writes rides and ride_passengers through RidesService;
  // safety checks that an SOS sender is on the ride with RidesService.findOne.
  exports: [RidesService, WomenOnlyService],
})
export class TripsModule {}
