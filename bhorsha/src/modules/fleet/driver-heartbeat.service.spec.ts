import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuditLogsService } from '../audit/audit-logs.service.js';
import { DriverHeartbeatService } from './driver-heartbeat.service.js';

const lastSeen = new Date('2026-12-06T06:00:00Z');

function setup(
  silent: { userId: number; lastLocationAt: Date | null }[] = [],
  offlineAfter?: string,
) {
  const manager = { name: 'transaction manager' };
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    manager,
    query: vi.fn().mockResolvedValue({ records: silent }),
  };
  const record = vi.fn().mockResolvedValue(undefined);
  const config = {
    get: (_key: string, fallback: unknown) => offlineAfter ?? fallback,
  };
  const service = new DriverHeartbeatService(
    { createQueryRunner: () => runner } as unknown as DataSource,
    { record } as unknown as AuditLogsService,
    config as unknown as ConfigService,
  );
  return { service, runner, record, manager };
}

describe('DriverHeartbeatService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sets silent drivers offline and audits each one as the system', async () => {
    const { service, runner, record, manager } = setup([
      { userId: 7, lastLocationAt: lastSeen },
      { userId: 9, lastLocationAt: null },
    ]);

    const ids = await service.sweep();

    expect(ids).toEqual([7, 9]);
    expect(runner.query.mock.calls[0][1]).toEqual(['120 seconds']);
    expect(record).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledWith(
      manager,
      { userId: null },
      'DRIVER_AUTO_OFFLINE',
      'driver_profiles',
      7,
      { status: 'ONLINE' },
      { status: 'OFFLINE', lastLocationAt: lastSeen },
    );
    expect(runner.commitTransaction).toHaveBeenCalledOnce();
  });

  it('writes nothing when every online driver is still sending', async () => {
    const { service, record } = setup([]);

    expect(await service.sweep()).toEqual([]);
    expect(record).not.toHaveBeenCalled();
  });

  it('uses DRIVER_OFFLINE_AFTER_SECONDS when it is set', async () => {
    const { service, runner } = setup([], '300');

    await service.sweep();

    expect(runner.query.mock.calls[0][1]).toEqual(['300 seconds']);
  });

  it('never throws, and rolls back when the database fails', async () => {
    const logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { service, runner } = setup();
    runner.query.mockRejectedValue(new Error('database down'));

    await expect(service.sweep()).resolves.toEqual([]);
    expect(runner.rollbackTransaction).toHaveBeenCalledOnce();
    expect(logError).toHaveBeenCalledOnce();
  });

  it('sweeps every 15 seconds until the app stops', () => {
    vi.useFakeTimers();
    const { service } = setup();
    const sweep = vi.spyOn(service, 'sweep').mockResolvedValue([]);

    service.onApplicationBootstrap();
    vi.advanceTimersByTime(30_000);
    expect(sweep).toHaveBeenCalledTimes(2);

    service.onModuleDestroy();
    vi.advanceTimersByTime(30_000);
    expect(sweep).toHaveBeenCalledTimes(2);
  });
});
