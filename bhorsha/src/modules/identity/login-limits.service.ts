import { HttpException, HttpStatus, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';
import { networkKey } from './network-key.js';

/** Failures count for this long (README §18: login is rate-limited per phone and per IP). */
const WINDOW = '15 minutes';
const HOUR_MS = 60 * 60_000;

/** 429 with the seconds to wait, in details and (from the exception filter) in Retry-After. */
export function tooManyRequests(message: string, retryAfterSeconds: number): HttpException {
  return new HttpException(
    { code: 'TOO_MANY_REQUESTS', message, details: { retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)) } },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/** "4 minutes", "1 minute". */
export function minutesText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/**
 * Login limits: LOGIN_FAILURES_PER_PHONE wrong passwords in 15 minutes (default 5) and a phone
 * must wait; LOGIN_FAILURES_PER_IP (default 30) and so must the network they came from (an IPv4
 * address or an IPv6 /64). A try is written down before its password is checked and counts as a
 * failure until it turns out right, so tries sent at the same moment count against each other: of
 * N at once, at most the limit get to bcrypt. A right password clears the phone's count. Old
 * failures and codes are pruned every hour.
 */
@Injectable()
export class LoginLimitsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('LoginLimits');
  private readonly perPhone: number;
  private readonly perNetwork: number;
  private readonly job = new IntervalJob('LoginLimitsPrune', HOUR_MS, () => this.prune());

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService,
  ) {
    // An empty setting means the default.
    this.perPhone = Number(config.get<string>('LOGIN_FAILURES_PER_PHONE') || 5);
    this.perNetwork = Number(config.get<string>('LOGIN_FAILURES_PER_IP') || 30);
  }

  onApplicationBootstrap(): void {
    this.job.start(10 * 60_000);
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  /**
   * Writes the try down and returns its id, or answers 429 (taking the try back) when the phone or
   * the network has failed too often lately. A wrong password leaves the try counted; a right one
   * calls clear(); release() takes a try back that was neither.
   */
  async begin(phone: string, ip: string | null): Promise<number> {
    const network = networkKey(ip);
    const [attempt]: { id: number }[] = await this.dataSource.query(
      'INSERT INTO login_failures (phone, ip) VALUES ($1, $2) RETURNING id',
      [phone, network],
    );
    // Counts this try and every try written before this statement began.
    const [row]: { phoneTries: number; phoneFreeIn: number | null; networkTries: number; networkFreeIn: number | null }[] =
      await this.dataSource.query(
        `SELECT count(*) FILTER (WHERE phone = $1)::int AS "phoneTries",
                extract(epoch FROM min(created_at) FILTER (WHERE phone = $1) + interval '${WINDOW}' - now())::float AS "phoneFreeIn",
                count(*) FILTER (WHERE ip = $2)::int AS "networkTries",
                extract(epoch FROM min(created_at) FILTER (WHERE ip = $2) + interval '${WINDOW}' - now())::float AS "networkFreeIn"
           FROM login_failures
          WHERE created_at > now() - interval '${WINDOW}' AND (phone = $1 OR ip = $2)`,
        [phone, network],
      );
    if (row.phoneTries > this.perPhone) {
      await this.release(attempt.id);
      const wait = row.phoneFreeIn ?? 60;
      throw tooManyRequests(
        `Too many wrong passwords for this phone: try again in ${minutesText(wait)}, or reset your password`,
        wait,
      );
    }
    if (network !== null && row.networkTries > this.perNetwork) {
      await this.release(attempt.id);
      const wait = row.networkFreeIn ?? 60;
      throw tooManyRequests(`Too many failed logins from this network: try again in ${minutesText(wait)}`, wait);
    }
    return attempt.id;
  }

  /** Takes back a try that was refused for another reason than its password. */
  async release(attemptId: number): Promise<void> {
    await this.dataSource.query('DELETE FROM login_failures WHERE id = $1', [attemptId]);
  }

  /** A right password: the phone starts again from zero (the network does not). */
  async clear(phone: string): Promise<void> {
    await this.dataSource.query('DELETE FROM login_failures WHERE phone = $1', [phone]);
  }

  /** Failures older than a day and codes older than a week are of no further use. */
  async prune(): Promise<void> {
    await this.dataSource.query(`DELETE FROM login_failures WHERE created_at < now() - interval '1 day'`);
    await this.dataSource.query(`DELETE FROM otp_codes WHERE created_at < now() - interval '7 days'`);
    this.logger.debug('Pruned old login failures and phone codes');
  }
}
