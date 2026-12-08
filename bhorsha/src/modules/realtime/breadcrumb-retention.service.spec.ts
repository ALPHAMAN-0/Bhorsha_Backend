import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { BREADCRUMB_DELETE_BATCH, BreadcrumbRetentionService } from './breadcrumb-retention.service.js';

const config = (values: Record<string, string> = {}) => ({ get: (key: string) => values[key] }) as unknown as ConfigService;

describe('BreadcrumbRetentionService.purge', () => {
  it('deletes in batches of 10 000 until a batch comes back short', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([[], BREADCRUMB_DELETE_BATCH])
      .mockResolvedValueOnce([[], BREADCRUMB_DELETE_BATCH])
      .mockResolvedValueOnce([[], 42]);
    const service = new BreadcrumbRetentionService({ query } as unknown as DataSource, config());
    expect(await service.purge()).toBe(2 * BREADCRUMB_DELETE_BATCH + 42);
    expect(query).toHaveBeenCalledTimes(3);
    expect(BREADCRUMB_DELETE_BATCH).toBe(10_000);
  });

  it('keeps 90 days by default and deletes by recorded_at with a LIMIT', async () => {
    const query = vi.fn().mockResolvedValue([[], 0]);
    await new BreadcrumbRetentionService({ query } as unknown as DataSource, config()).purge();
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('DELETE FROM ride_breadcrumbs');
    expect(sql).toContain('recorded_at < now() - make_interval(days => $1)');
    expect(sql).toContain('LIMIT $2');
    expect(params).toEqual([90, 10_000]);
  });

  it('reads BREADCRUMB_RETENTION_DAYS, and falls back to 90 for a value that is not a whole number of days', async () => {
    const days = async (value: string) => {
      const query = vi.fn().mockResolvedValue([[], 0]);
      await new BreadcrumbRetentionService({ query } as unknown as DataSource, config({ BREADCRUMB_RETENTION_DAYS: value })).purge();
      return (query.mock.calls[0] as [string, number[]])[1][0];
    };
    expect(await days('30')).toBe(30);
    expect(await days('0')).toBe(90);
    expect(await days('soon')).toBe(90);
  });

  it('runs once a day as a job, and a database error is logged, never thrown', async () => {
    const query = vi.fn().mockRejectedValue(new Error('db down'));
    const service = new BreadcrumbRetentionService({ query } as unknown as DataSource, config());
    expect(service.everyMs).toBe(24 * 60 * 60 * 1000);
    await expect(service.runNow()).resolves.toBe(true);
  });
});
