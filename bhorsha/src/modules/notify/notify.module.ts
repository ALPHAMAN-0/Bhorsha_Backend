import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotifyService } from './notify.service.js';
import { SMS_PROVIDER, smsProviderFrom } from './sms.provider.js';

/**
 * Sends email over SMTP (Mailpit in development) or Resend (MAIL_PROVIDER=resend): SOS alerts for
 * SafetyModule, trip receipts for TripsModule, welcome emails for IdentityModule. And SMS through the
 * SMS_PROVIDER port: sign-up and password codes for IdentityModule.
 */
@Module({
  providers: [
    NotifyService,
    { provide: SMS_PROVIDER, inject: [ConfigService, NotifyService], useFactory: smsProviderFrom },
  ],
  exports: [NotifyService, SMS_PROVIDER],
})
export class NotifyModule {}
