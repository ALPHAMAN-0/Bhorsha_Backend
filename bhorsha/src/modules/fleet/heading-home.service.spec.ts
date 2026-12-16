import { ConflictException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DataSource, Repository } from 'typeorm';
import { ROLES_KEY } from '../../common/decorators/roles.decorator.js';
import { Role } from '../identity/entities/user.entity.js';
import type { LedgerService } from '../ledger/ledger.service.js';
import type { LocationService } from '../realtime/location.service.js';
import { DriversService } from './drivers.service.js';
import { DriverAvailability, type DriverProfile, DriverVerification } from './entities/driver-profile.entity.js';
import { HeadingHomeController } from './heading-home.controller.js';
import { HeadingHomeEnd, type HeadingHomeRow } from './heading-home.js';
import { HeadingHomeService } from './heading-home.service.js';

const MIN = 60_000;

/** An in-memory heading_home_sessions table; `clock` stands in for now(), `today` for the Dhaka date. */
function setup(opts: { drivers?: number[] } = {}) {
  const drivers = opts.drivers ?? [5];
  const rows: HeadingHomeRow[] = [];
  const state = { clock: Date.now(), today: '2026-12-16' };
  const isOpen = (r: HeadingHomeRow) => r.ended_at === null && r.expires_at.getTime() > state.clock;

  const rowsOf = (sql: string, p: unknown[]): unknown[] => {
    if (sql.includes('FROM driver_profiles')) {
      return drivers.includes(p[0] as number) ? [{ user_id: p[0] }] : [];
    }
    if (sql.includes("SET ended_at = expires_at, end_reason = 'EXPIRED'")) {
      rows
        .filter((r) => r.driver_id === p[0] && r.ended_at === null && r.expires_at.getTime() <= state.clock)
        .forEach((r) => Object.assign(r, { ended_at: r.expires_at, end_reason: HeadingHomeEnd.EXPIRED }));
      return [];
    }
    if (sql.includes('SET ended_at = LEAST')) {
      rows
        .filter((r) => r.driver_id === p[0] && r.ended_at === null)
        .forEach((r) => {
          const expired = r.expires_at.getTime() <= state.clock;
          Object.assign(r, {
            ended_at: new Date(Math.min(state.clock, r.expires_at.getTime())),
            end_reason: expired ? HeadingHomeEnd.EXPIRED : p[1],
          });
        });
      return [];
    }
    if (sql.includes('count(*)::int AS used')) {
      return [{ used: rows.filter((r) => r.driver_id === p[0] && r.service_day === state.today).length }];
    }
    if (sql.includes('SELECT id FROM heading_home_sessions')) {
      return rows.filter((r) => r.driver_id === p[0] && r.ended_at === null).map((r) => ({ id: r.id }));
    }
    if (sql.includes('expires_at > now()')) {
      return rows.filter((r) => r.driver_id === p[0] && isOpen(r));
    }
    if (sql.startsWith('INSERT INTO heading_home_sessions')) {
      const row: HeadingHomeRow = {
        id: rows.length + 1,
        driver_id: p[0] as number,
        dest_lat: String(p[1]),
        dest_lng: String(p[2]),
        label: p[3] as string | null,
        service_day: state.today,
        started_at: new Date(state.clock),
        expires_at: new Date(state.clock + (p[4] as number) * MIN),
        ended_at: null,
        end_reason: null,
      };
      rows.push(row);
      return [row];
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  };

  const query = vi.fn((sql: string, params: unknown[] = [], structured?: boolean) => {
    const result = rowsOf(sql.trim(), params);
    return Promise.resolve(structured ? { records: result } : result);
  });
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const dataSource = { createQueryRunner: () => runner, query: (sql: string, p: unknown[]) => query(sql, p) };
  const service = new HeadingHomeService(dataSource as unknown as DataSource);
  return { service, rows, state };
}

const place = { lat: 23.9, lng: 90.4, label: 'Home' };

describe('HeadingHomeService', () => {
  it('turns on for 2 hours and counts the use', async () => {
    const { service, rows } = setup();
    const result = await service.start(5, place);
    expect(result).toMatchObject({ active: { lat: 23.9, lng: 90.4, label: 'Home' }, uses_today: 1, uses_left: 1 });
    expect(rows[0].expires_at.getTime() - rows[0].started_at.getTime()).toBe(120 * MIN);
    await expect(service.destinationOf(5)).resolves.toEqual({ lat: 23.9, lng: 90.4 });
  });

  it('refuses a second start while one is on', async () => {
    const { service } = setup();
    await service.start(5, place);
    await expect(service.start(5, place)).rejects.toThrow('already on');
  });

  it('allows only 2 uses a day, even when they were turned off early', async () => {
    const { service } = setup();
    await service.start(5, place);
    await service.stop(5);
    await service.start(5, place);
    await service.stop(5);
    await expect(service.start(5, place)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.status(5)).resolves.toMatchObject({ active: null, uses_today: 2, uses_left: 0 });
  });

  it('gives 2 new uses on the next Dhaka day', async () => {
    const { service, state } = setup();
    await service.start(5, place);
    await service.stop(5);
    await service.start(5, place);
    await service.stop(5);
    state.today = '2026-12-17';
    await expect(service.start(5, place)).resolves.toMatchObject({ uses_today: 1 });
  });

  it('stops applying after 2 hours and is closed as EXPIRED on the next start', async () => {
    const { service, rows, state } = setup();
    await service.start(5, place);
    state.clock += 121 * MIN;
    await expect(service.destinationOf(5)).resolves.toBeNull();
    await expect(service.status(5)).resolves.toMatchObject({ active: null });
    await service.start(5, place);
    expect(rows[0].end_reason).toBe(HeadingHomeEnd.EXPIRED);
  });

  it('turning off records the reason; turning off twice is harmless', async () => {
    const { service, rows } = setup();
    await service.start(5, place);
    await service.stop(5);
    await expect(service.stop(5)).resolves.toMatchObject({ active: null, uses_today: 1 });
    expect(rows[0].end_reason).toBe(HeadingHomeEnd.TURNED_OFF);
  });

  it('refuses a user without a driver profile', async () => {
    const { service } = setup({ drivers: [] });
    await expect(service.start(5, place)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('Going offline ends heading home', () => {
  it('DriversService ends an open use when the driver goes offline', async () => {
    const profile = {
      userId: 5,
      verification: DriverVerification.VERIFIED,
      status: DriverAvailability.ONLINE,
      user: { suspendedUntil: null },
    } as unknown as DriverProfile;
    const end = vi.fn();
    const headingHome = { end } as unknown as HeadingHomeService;
    const service = new DriversService(
      { findOne: vi.fn().mockResolvedValue(profile), update: vi.fn() } as unknown as Repository<DriverProfile>,
      { driverPosition: vi.fn() } as unknown as LedgerService,
      { driverOffline: vi.fn() } as unknown as LocationService,
      headingHome,
    );
    await service.updateStatus(5, { status: DriverAvailability.OFFLINE });
    expect(end).toHaveBeenCalledWith(5, HeadingHomeEnd.WENT_OFFLINE);
  });
});

describe('HeadingHomeController', () => {
  it('is for drivers only', () => {
    expect(new Reflector().get(ROLES_KEY, HeadingHomeController)).toEqual([Role.DRIVER]);
  });
});
