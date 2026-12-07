import { Module } from '@nestjs/common';
import { NotifyService } from './notify.service.js';

/** Sends email over SMTP (Mailpit in development): SOS alerts for SafetyModule, trip receipts for TripsModule. */
@Module({
  providers: [NotifyService],
  exports: [NotifyService],
})
export class NotifyModule {}
