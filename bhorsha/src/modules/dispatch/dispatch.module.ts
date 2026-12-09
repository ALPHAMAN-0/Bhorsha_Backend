import { Module } from '@nestjs/common';
import { FleetModule } from '../fleet/fleet.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import {
  DispatchInspectorController,
  DispatchOffersController,
  DispatchRetryController,
} from './dispatch.controller.js';
import { DispatchService } from './dispatch.service.js';
import { DispatchSettings } from './dispatch-settings.js';

/**
 * Dispatch (S10, README §11): offers a booked ride to nearby drivers, one by one and then in a
 * wave, with its state in dispatch_attempts. Trips starts it after a booking, asks it before an
 * accept and re-dispatches through it when a driver cancels. DISPATCH_ENABLED=false keeps the old
 * pull model. The live driver locations and the socket events come from the global RealtimeModule.
 */
@Module({
  imports: [
    FleetModule, // drivers only
    LedgerModule, // the dues limit keeps a driver out of the candidates
  ],
  controllers: [DispatchOffersController, DispatchRetryController, DispatchInspectorController],
  providers: [DispatchSettings, DispatchService],
  exports: [DispatchService],
})
export class DispatchModule {}
