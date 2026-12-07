import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, type QueryResult } from 'typeorm';
import { runInTransaction } from '../../common/transaction.js';
import { AuditLogsService } from '../audit/audit-logs.service.js';

/** The driver app sends its location every 10 s while online (README §10). */
export const DEFAULT_OFFLINE_AFTER_SECONDS = 120;
const SWEEP_EVERY_MS = 15_000;

/**
 * ONLINE drivers who have sent no location and changed nothing for the given
 * time. updated_at is set by a trigger on every change, so going online also
 * starts the clock: a driver has the same time to send the first location.
 */
const GO_OFFLINE_SQL = `
UPDATE driver_profiles
   SET status = 'OFFLINE'
 WHERE status = 'ONLINE'
   AND updated_at < now() - $1::interval
   AND (last_location_at IS NULL OR last_location_at < now() - $1::interval)
RETURNING user_id AS "userId", last_location_at AS "lastLocationAt"`;

interface SilentDriver {
  userId: number;
  lastLocationAt: Date | null;
}

/**
 * FR-DR-3: heartbeat loss sets a driver offline, so riders are never matched
 * with a phone that is switched off or out of signal. Every 15 s a sweep sets
 * drivers OFFLINE when their location has stopped arriving for
 * DRIVER_OFFLINE_AFTER_SECONDS (default 120), and writes a system audit row
 * (no user) for each one. The driver goes online again with PATCH /drivers/me/status.
 */
@Injectable()
export class DriverHeartbeatService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DriverHeartbeatService.name);
  private readonly offlineAfterSeconds: number;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly dataSource: DataSource,
    private readonly auditLogsService: AuditLogsService,
    config: ConfigService,
  ) {
    this.offlineAfterSeconds = Number(
      config.get('DRIVER_OFFLINE_AFTER_SECONDS', DEFAULT_OFFLINE_AFTER_SECONDS),
    );
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.timer.unref(); // never keeps the process alive on its own
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Sets every silent driver OFFLINE and returns their ids. Never throws. */
  async sweep(): Promise<number[]> {
    try {
      return await runInTransaction(this.dataSource, async (runner) => {
        const result: QueryResult<SilentDriver> = await runner.query(
          GO_OFFLINE_SQL,
          [`${this.offlineAfterSeconds} seconds`],
          true,
        );
        for (const driver of result.records) {
          await this.auditLogsService.record(
            runner.manager,
            { userId: null }, // the system, not a person
            'DRIVER_AUTO_OFFLINE',
            'driver_profiles',
            driver.userId,
            { status: 'ONLINE' },
            { status: 'OFFLINE', lastLocationAt: driver.lastLocationAt },
          );
        }
        if (result.records.length > 0) {
          this.logger.log(
            `${result.records.length} driver(s) sent no location for ${this.offlineAfterSeconds} s and are now offline`,
          );
        }
        return result.records.map((driver) => driver.userId);
      });
    } catch (error) {
      this.logger.error(
        `The driver heartbeat sweep failed: ${(error as Error).message}`,
      );
      return [];
    }
  }
}
