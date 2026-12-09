import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { DataSource, type QueryResult, type QueryRunner } from 'typeorm';
import { maskPhone, SMS_PROVIDER, type SmsProvider } from '../notify/sms.provider.js';
import { minutesText, tooManyRequests } from './login-limits.service.js';
import { networkKey } from './network-key.js';

export enum OtpPurpose {
  SIGN_UP = 'SIGN_UP',
  PASSWORD_RESET = 'PASSWORD_RESET',
}

/** README §18: 6 digits, valid 5 minutes, at most 5 tries. */
const CODE_MINUTES = 5;
export const OTP_MAX_TRIES = 5;
/** A new code for the same phone no sooner than this. */
const RESEND_AFTER_SECONDS = 60;

/**
 * What a request for a code texts: the code; for sign-up with a phone that already has an account,
 * a note saying so (only the phone's owner reads it, so the answer itself never tells who has an
 * account); for a reset with a phone that has none, nothing. Every request counts as a send.
 */
export type OtpDelivery = 'CODE' | 'ACCOUNT_EXISTS' | 'NONE';

export interface OtpSent {
  sentTo: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

const invalid = (message: string, triesLeft: number | null = null) =>
  new BadRequestException({ code: 'OTP_INVALID', message, details: triesLeft === null ? null : { triesLeft } });

/**
 * Phone codes for sign-up and password reset. A code is stored only as an HMAC (keyed from the
 * access-token secret), works once, and only the newest code of a phone and purpose counts.
 * Sends are limited per phone (one a minute, OTP_SENDS_PER_PHONE_HOUR an hour, default 5) and per
 * network (OTP_SENDS_PER_IP_HOUR, default 30; an IPv4 address or an IPv6 /64). A send is written
 * down before the limits are counted, so sends at the same moment count against each other.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger('OTP');
  private readonly key: Buffer;
  private readonly perPhoneHour: number;
  private readonly perIpHour: number;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    config: ConfigService,
  ) {
    this.key = createHmac('sha256', config.getOrThrow<string>('JWT_ACCESS_SECRET')).update('bhorsha-otp-v1').digest();
    this.perPhoneHour = Number(config.get<string>('OTP_SENDS_PER_PHONE_HOUR') || 5);
    this.perIpHour = Number(config.get<string>('OTP_SENDS_PER_IP_HOUR') || 30);
  }

  /**
   * Makes a new code and texts what the delivery says. The answer and the limits are the same for
   * every delivery; only the phone's owner sees the difference. A code that was not texted is
   * stored all the same (a code nobody knows), so the newest code of the phone stays unknown.
   */
  async send(phone: string, purpose: OtpPurpose, ip: string | null, delivery: OtpDelivery = 'CODE'): Promise<OtpSent> {
    const network = networkKey(ip);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const [sent]: { id: number }[] = await this.dataSource.query(
      `INSERT INTO otp_codes (phone, purpose, code_hash, requested_ip, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
       RETURNING id`,
      [phone, purpose, this.hash(phone, purpose, code), network, CODE_MINUTES],
    );
    try {
      await this.assertCanSend(phone, network, sent.id);
    } catch (refused) {
      await this.forget(sent.id);
      throw refused;
    }
    const text = delivery === 'CODE' ? messageFor(purpose, code) : delivery === 'ACCOUNT_EXISTS' ? ACCOUNT_EXISTS : null;
    if (text !== null) {
      try {
        await this.sms.send(phone, text);
      } catch (error) {
        // Not texted: it does not count, and the code before it stays the newest.
        await this.forget(sent.id);
        this.logger.warn(`The text to ${maskPhone(phone)} was not sent: ${(error as Error).message}`);
        throw new ServiceUnavailableException('The code could not be sent: try again in a minute');
      }
    }
    return { sentTo: maskPhone(phone), expiresInSeconds: CODE_MINUTES * 60, resendAfterSeconds: RESEND_AFTER_SECONDS };
  }

  /**
   * Checks a code and returns its id; consume() then uses it up in the caller's transaction. Every
   * try counts at once (outside that transaction), a right one too: a code allows 5 tries in all,
   * so a sign-up refused for another reason (a taken email) can use it again within those.
   */
  async check(phone: string, purpose: OtpPurpose, code: string): Promise<number> {
    const [tried] = await this.updated<{ id: number; code_hash: string; attempts: number }>(
      `UPDATE otp_codes SET attempts = attempts + 1
        WHERE id = (SELECT id FROM otp_codes WHERE phone = $1 AND purpose = $2 ORDER BY id DESC LIMIT 1)
          AND used_at IS NULL AND expires_at > now() AND attempts < $3
       RETURNING id, code_hash, attempts`,
      [phone, purpose, OTP_MAX_TRIES],
    );
    if (!tried) {
      throw await this.whyNot(phone, purpose);
    }
    const expected = Buffer.from(this.hash(phone, purpose, code), 'hex');
    if (!timingSafeEqual(Buffer.from(tried.code_hash, 'hex'), expected)) {
      const left = OTP_MAX_TRIES - tried.attempts;
      throw invalid(left > 0 ? `Wrong code: ${left} ${left === 1 ? 'try' : 'tries'} left` : 'Wrong code: ask for a new one', left);
    }
    return tried.id;
  }

  /** Uses the code up, in the caller's transaction: a code works once. */
  async consume(runner: QueryRunner, otpId: number): Promise<void> {
    const result: QueryResult = await runner.query(
      'UPDATE otp_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id',
      [otpId],
      true,
    );
    if (result.records.length === 0) {
      throw invalid('This code was already used: ask for a new one');
    }
  }

  private async whyNot(phone: string, purpose: OtpPurpose): Promise<BadRequestException> {
    const [latest]: { used: boolean; expired: boolean; attempts: number }[] = await this.dataSource.query(
      `SELECT used_at IS NOT NULL AS used, expires_at <= now() AS expired, attempts
         FROM otp_codes WHERE phone = $1 AND purpose = $2 ORDER BY id DESC LIMIT 1`,
      [phone, purpose],
    );
    if (!latest) {
      return invalid('No code was sent to this phone: ask for one first');
    }
    if (latest.used) {
      return invalid('This code was already used: ask for a new one');
    }
    if (latest.attempts >= OTP_MAX_TRIES) {
      return invalid('Too many wrong codes: ask for a new one', 0);
    }
    return invalid('The code has expired: ask for a new one');
  }

  /**
   * 429 when this send (already written down, as sentId) is over a limit. The counts take in this
   * send and every send written before the query began, so of sends at the same moment no more get
   * through than the limits allow (sometimes fewer, which is the safe side).
   */
  private async assertCanSend(phone: string, network: string | null, sentId: number): Promise<void> {
    const [row]: {
      phoneSends: number;
      lastAgo: number | null;
      phoneFreeIn: number | null;
      networkSends: number;
      networkFreeIn: number | null;
    }[] = await this.dataSource.query(
      `SELECT count(*) FILTER (WHERE phone = $1)::int AS "phoneSends",
              extract(epoch FROM now() - max(created_at) FILTER (WHERE phone = $1 AND id <> $3))::float AS "lastAgo",
              extract(epoch FROM min(created_at) FILTER (WHERE phone = $1) + interval '1 hour' - now())::float AS "phoneFreeIn",
              count(*) FILTER (WHERE requested_ip = $2)::int AS "networkSends",
              extract(epoch FROM min(created_at) FILTER (WHERE requested_ip = $2) + interval '1 hour' - now())::float AS "networkFreeIn"
         FROM otp_codes
        WHERE created_at > now() - interval '1 hour' AND (phone = $1 OR requested_ip = $2)`,
      [phone, network, sentId],
    );
    if (row.lastAgo !== null && row.lastAgo < RESEND_AFTER_SECONDS) {
      const wait = RESEND_AFTER_SECONDS - row.lastAgo;
      throw tooManyRequests(`A code was just sent: ask again in ${Math.ceil(wait)} seconds`, wait);
    }
    if (row.phoneSends > this.perPhoneHour) {
      const wait = row.phoneFreeIn ?? 60;
      throw tooManyRequests(`Too many codes for this phone: ask again in ${minutesText(wait)}`, wait);
    }
    if (network !== null && row.networkSends > this.perIpHour) {
      const wait = row.networkFreeIn ?? 60;
      throw tooManyRequests(`Too many codes from this network: ask again in ${minutesText(wait)}`, wait);
    }
  }

  /** Takes back a send that was refused or not texted. */
  private async forget(sentId: number): Promise<void> {
    await this.dataSource.query('DELETE FROM otp_codes WHERE id = $1', [sentId]);
  }

  /** DataSource.query answers an UPDATE ... RETURNING with [rows, count] on Postgres. */
  private async updated<T>(sql: string, params: unknown[]): Promise<T[]> {
    const [rows] = (await this.dataSource.query(sql, params)) as [T[], number];
    return rows;
  }

  private hash(phone: string, purpose: OtpPurpose, code: string): string {
    return createHmac('sha256', this.key).update(`${purpose}:${phone}:${code}`).digest('hex');
  }
}

const ACCOUNT_EXISTS =
  'This phone already has a Bhorsha account: log in, or reset your password in the app. If you did not ask, ignore this message.';

function messageFor(purpose: OtpPurpose, code: string): string {
  return purpose === OtpPurpose.SIGN_UP
    ? `Your Bhorsha sign-up code is ${code}. It expires in ${CODE_MINUTES} minutes. Never share it.`
    : `Your Bhorsha password reset code is ${code}. It expires in ${CODE_MINUTES} minutes. If you did not ask for it, ignore this message.`;
}
