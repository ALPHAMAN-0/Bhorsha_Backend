import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { NotifyService } from './notify.service.js';

/** Nest injection token for the SMS provider that SMS_PROVIDER picks. */
export const SMS_PROVIDER = Symbol('SMS_PROVIDER');

/** The port every SMS gateway implements: sign-up and password codes now, SOS alerts next (R15). */
export interface SmsProvider {
  readonly name: string;
  /** True when a text only goes to the log. Nobody gets it, so an SOS must not call it sent. */
  readonly logOnly?: boolean;
  /** Sends one text message; throws when the gateway did not take it. */
  send(to: string, text: string): Promise<void>;
}

/** +8801712345678 -> +8801•••••5678: enough to tell numbers apart, in logs and answers. */
export function maskPhone(phone: string): string {
  return phone.length > 9 ? `${phone.slice(0, 5)}•••••${phone.slice(-4)}` : '•••••';
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * For development and demos: no SMS leaves the machine. The message goes to the log and, in
 * development, a copy to the mail catcher (Mailpit, http://localhost:8025), as README §18
 * describes. Production refuses it unless ALLOW_CONSOLE_SMS=true, for a closed demo where the team
 * reads the codes from the log: anyone who can read that log can then log in as anyone. There it
 * logs as a warning and mails nothing, as the SMTP server may be a real relay.
 */
export class ConsoleSmsProvider implements SmsProvider {
  readonly name = 'console';
  readonly logOnly: boolean;
  private readonly logger = new Logger('SMS');

  constructor(
    private readonly notify: Pick<NotifyService, 'sendEmail'>,
    private readonly mailCopy = true,
  ) {
    this.logOnly = !mailCopy;
  }

  async send(to: string, text: string): Promise<void> {
    if (!this.mailCopy) {
      this.logger.warn(`SMS to ${maskPhone(to)} (console provider, not sent): ${text}`);
      return;
    }
    this.logger.log(`SMS to ${maskPhone(to)}: ${text}`);
    // Best effort and not awaited: the mail catcher may not be running.
    void this.notify
      .sendEmail({
        to: `sms-${to.replace(/\D/g, '')}@sms.bhorsha.local`,
        subject: `SMS to ${to}`,
        html: `<pre style="font-size:16px">${escapeHtml(text)}</pre>`,
        text,
        fromName: 'Bhorsha SMS (development)',
      })
      .catch(() => false);
  }
}

/** SMS_PROVIDER=console is the only one so far; a gateway (an account) comes with R15. */
export function smsProviderFrom(config: ConfigService, notify: NotifyService): SmsProvider {
  const name = config.get<string>('SMS_PROVIDER') || 'console';
  if (name !== 'console') {
    throw new Error(`SMS_PROVIDER must be console (the only SMS provider so far), not ${name}`);
  }
  const production = config.get<string>('NODE_ENV') === 'production';
  if (production) {
    new Logger('SMS').warn('SMS_PROVIDER=console in production (ALLOW_CONSOLE_SMS): codes are written to the log');
  }
  return new ConsoleSmsProvider(notify, !production);
}
