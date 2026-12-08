import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../../common/jobs/interval-job.js';

export const DEFAULT_BREADCRUMB_RETENTION_DAYS = 90;
export const BREADCRUMB_DELETE_BATCH = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_RUN_AFTER_MS = 10 * 60_000;

/**
 * Location history is kept BREADCRUMB_RETENTION_DAYS (default 90, README NFR-08). Once a day the
 * older ride_breadcrumbs rows are deleted, 10 000 per statement so no single delete holds a long
 * lock or writes a huge chunk of WAL.
 */
@Injectable()
export class BreadcrumbRetentionService implements OnModuleInit, OnModuleDestroy {
  readonly everyMs = DAY_MS;
  private readonly retentionDays: number;
  private readonly job = new IntervalJob('BreadcrumbRetention', DAY_MS, () => this.purge());

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(ConfigService) config: ConfigService,
  ) {
    // The environment check allows only whole numbers from 1 to 3650; anything else keeps the default.
    const days = Number(config.get<string>('BREADCRUMB_RETENTION_DAYS') || DEFAULT_BREADCRUMB_RETENTION_DAYS);
    this.retentionDays = Number.isSafeInteger(days) && days >= 1 ? days : DEFAULT_BREADCRUMB_RETENTION_DAYS;
  }

  onModuleInit(): void {
    this.job.start(FIRST_RUN_AFTER_MS);
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  /** Runs the purge now unless one is running. Never throws. */
  runNow(): Promise<boolean> {
    return this.job.runOnce();
  }

  /** Deletes the expired breadcrumbs batch by batch. Returns how many rows went. */
  async purge(): Promise<number> {
    let total = 0;
    for (;;) {
      const [, deleted] = (await this.dataSource.query(
        `DELETE FROM ride_breadcrumbs WHERE id IN (
           SELECT id FROM ride_breadcrumbs WHERE recorded_at < now() - make_interval(days => $1)
           LIMIT $2 FOR UPDATE SKIP LOCKED)`,
        [this.retentionDays, BREADCRUMB_DELETE_BATCH],
      )) as [unknown[], number];
      total += deleted;
      if (deleted < BREADCRUMB_DELETE_BATCH) {
        return total;
      }
    }
  }
}
