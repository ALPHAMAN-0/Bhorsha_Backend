import { Module } from '@nestjs/common';
import { NotifyModule } from '../notify/notify.module.js';
import { TripsModule } from '../trips/trips.module.js';
import { SafetyController } from './safety.controller.js';
import { SafetyService } from './safety.service.js';
import { TrackingController } from './tracking.controller.js';

/**
 * SOS alerts (README section 8: the safety module). Each SOS is kept in sos_events, emailed to the
 * safety inbox, shown to ops live and sent by SMS, with a live-tracking link, to the sender's
 * emergency contact (R15). RealtimeModule is global: the ops alert and the driver's live position.
 */
@Module({
  imports: [
    TripsModule, // RidesService.findOne: the sender must be on the ride
    NotifyModule, // the alert email and the SMS to the emergency contact
  ],
  controllers: [SafetyController, TrackingController],
  providers: [SafetyService],
})
export class SafetyModule {}
