import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { IDEMPOTENT_KEY } from '../../common/decorators/idempotency-key.decorator.js';
import { ROLES_KEY } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { PricingService } from '../pricing/pricing.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import type { RidesService } from '../trips/rides.service.js';
import { effectiveStatus, SharePromptStatus, type SharePromptRow, toSharePromptView } from './share-prompt.js';
import { SharePromptsController } from './share-prompts.controller.js';
import { SharePromptsService } from './share-prompts.service.js';

const driver: AuthUser = { id: 20, role: Role.DRIVER, suspendedUntil: null };
const rider: AuthUser = { id: 7, role: Role.RIDER, suspendedUntil: null };
const stranger: AuthUser = { id: 8, role: Role.RIDER, suspendedUntil: null };

interface World {
  ride: { id: number; driver_id: number | null; status: string; vehicle_type: string; is_shared: boolean };
  seats: Array<{ id: number; rider_id: number; seats: number; distance_m: number; pickup_lat: string; pickup_lng: string; locked_fare_paisa: string }>;
  prompts: SharePromptRow[];
  suspendedUntil: Date | null;
  clock: number;
}

function setup(overrides: Partial<World> = {}, sharedFarePaisa = 12_000) {
  const w: World = {
    ride: { id: 8, driver_id: 20, status: 'IN_PROGRESS', vehicle_type: 'CAR', is_shared: false },
    seats: [{ id: 31, rider_id: 7, seats: 1, distance_m: 6000, pickup_lat: '23.78', pickup_lng: '90.40', locked_fare_paisa: '18000' }],
    prompts: [],
    suspendedUntil: null,
    clock: Date.now(),
    ...overrides,
  };
  const rowsOf = (sql: string, p: unknown[]): unknown[] => {
    if (sql.startsWith('SELECT suspended_until')) return [{ suspended_until: w.suspendedUntil }];
    if (sql.includes('FROM rides WHERE id = $1 FOR UPDATE')) return w.ride.id === p[0] ? [{ ...w.ride }] : [];
    if (sql.startsWith('SELECT id FROM share_prompts WHERE ride_id')) return w.prompts.filter((x) => x.ride_id === p[0]);
    if (sql.includes('FROM ride_passengers')) return w.seats;
    if (sql.startsWith('INSERT INTO share_prompts')) {
      const row: SharePromptRow = {
        id: w.prompts.length + 1,
        ride_id: p[0] as number,
        passenger_id: p[1] as number,
        rider_id: p[2] as number,
        driver_id: p[3] as number,
        status: SharePromptStatus.PENDING,
        solo_fare_paisa: String(p[4]),
        shared_fare_paisa: String(p[5]),
        pricing_snapshot: JSON.parse(p[6] as string),
        expires_at: new Date(w.clock + (p[7] as number) * 1000),
        responded_at: null,
        created_at: new Date(w.clock),
      };
      w.prompts.push(row);
      return [row];
    }
    if (sql.includes('FROM share_prompts WHERE ride_id = $1')) return w.prompts.filter((x) => x.ride_id === p[0]);
    if (sql.includes('FROM share_prompts WHERE id = $1')) return w.prompts.filter((x) => x.id === p[0]);
    if (sql.includes("SET status = 'EXPIRED'")) {
      w.prompts
        .filter((x) => x.id === p[0] && x.status === SharePromptStatus.PENDING && x.expires_at.getTime() <= w.clock)
        .forEach((x) => Object.assign(x, { status: SharePromptStatus.EXPIRED, responded_at: x.expires_at }));
      return [];
    }
    if (sql.includes('SET status = $2, responded_at = now()')) {
      const x = w.prompts.find((r) => r.id === p[0] && r.status === SharePromptStatus.PENDING);
      if (!x) return [];
      Object.assign(x, { status: p[1], responded_at: new Date(w.clock) });
      return [x];
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  };
  const query = vi.fn((sql: string, params: unknown[] = [], structured?: boolean) => {
    const result = rowsOf(sql.trim(), params);
    return Promise.resolve(structured ? { records: result } : result);
  });
  const runner = {
    connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(), release: vi.fn(),
    query,
  };
  const dataSource = { createQueryRunner: () => runner, query: (sql: string, p: unknown[]) => query(sql, p) };
  const priceTrip = vi.fn().mockResolvedValue({ farePaisa: sharedFarePaisa, snapshot: { isShared: true, commissionBps: 1500 } });
  const openForSharing = vi.fn(async () => {
    w.ride.is_shared = true;
  });
  const rideChanged = vi.fn();
  const service = new SharePromptsService(
    dataSource as unknown as DataSource,
    { priceTrip } as unknown as PricingService,
    { openForSharing } as unknown as RidesService,
    { rideChanged } as unknown as RealtimeService,
  );
  vi.spyOn(Date, 'now').mockImplementation(() => w.clock);
  return { service, w, priceTrip, openForSharing, rideChanged, runner };
}

afterEach(() => vi.restoreAllMocks());

describe('SharePromptsService.ask', () => {
  it('asks the solo rider with the lower shared fare and 60 s to answer', async () => {
    const { service, priceTrip, rideChanged, w } = setup();
    const view = await service.ask(driver, 8);
    expect(priceTrip).toHaveBeenCalledWith('CAR', 6000, true, { pickup: { lat: 23.78, lng: 90.4 } });
    expect(view).toMatchObject({ status: 'PENDING', solo_fare_tk: 180, shared_fare_tk: 120, saving_tk: 60, seconds_left: 60 });
    expect(w.prompts[0]).toMatchObject({ passenger_id: 31, rider_id: 7, driver_id: 20 });
    expect(rideChanged).toHaveBeenCalledWith(8);
  });

  it("refuses another driver's ride, a ride not running and a ride already shared", async () => {
    await expect(setup({ ride: { id: 8, driver_id: 99, status: 'IN_PROGRESS', vehicle_type: 'CAR', is_shared: false } }).service.ask(driver, 8)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup({ ride: { id: 8, driver_id: 20, status: 'COMPLETED', vehicle_type: 'CAR', is_shared: false } }).service.ask(driver, 8)).rejects.toThrow('not running');
    await expect(setup({ ride: { id: 8, driver_id: 20, status: 'ACCEPTED', vehicle_type: 'CAR', is_shared: true } }).service.ask(driver, 8)).rejects.toThrow('already shared');
    await expect(setup().service.ask(driver, 99)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a bike: it has one seat', async () => {
    const { service } = setup({ ride: { id: 8, driver_id: 20, status: 'ACCEPTED', vehicle_type: 'BIKE', is_shared: false } });
    await expect(service.ask(driver, 8)).rejects.toThrow("can't be shared");
  });

  it('asks only once per ride', async () => {
    const { service } = setup();
    await service.ask(driver, 8);
    await expect(service.ask(driver, 8)).rejects.toThrow('asked only once');
  });

  it('does not ask when sharing would not lower the fare', async () => {
    const { service, w } = setup({}, 18_000);
    await expect(service.ask(driver, 8)).rejects.toThrow('would not lower');
    expect(w.prompts).toHaveLength(0);
  });

  it('refuses a suspended driver', async () => {
    const { service } = setup({ suspendedUntil: new Date(Date.now() + 3_600_000) });
    await expect(service.ask(driver, 8)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('SharePromptsService answers', () => {
  it('accepting opens the ride and lowers the fare at once', async () => {
    const { service, openForSharing, w } = setup();
    const asked = await service.ask(driver, 8);
    const view = await service.accept(rider, asked.id);
    expect(view.status).toBe('ACCEPTED');
    expect(openForSharing).toHaveBeenCalledWith(expect.anything(), 8, 31, 12_000, {
      isShared: true,
      commissionBps: 1500,
      sharePromptId: asked.id,
      soloFarePaisa: 18_000,
    });
    expect(w.prompts[0].responded_at).not.toBeNull();
  });

  it('declining changes nothing', async () => {
    const { service, openForSharing } = setup();
    const asked = await service.ask(driver, 8);
    await expect(service.decline(rider, asked.id)).resolves.toMatchObject({ status: 'DECLINED' });
    expect(openForSharing).not.toHaveBeenCalled();
    await expect(service.accept(rider, asked.id)).rejects.toThrow('already answered');
  });

  it('no answer within 60 s counts as no, and the row is closed as EXPIRED', async () => {
    const { service, openForSharing, w } = setup();
    const asked = await service.ask(driver, 8);
    w.clock += 61_000;
    await expect(service.accept(rider, asked.id)).rejects.toBeInstanceOf(ConflictException);
    expect(w.prompts[0].status).toBe('EXPIRED');
    expect(openForSharing).not.toHaveBeenCalled();
  });

  it("is only the asked rider's to answer, and to see", async () => {
    const { service } = setup();
    const asked = await service.ask(driver, 8);
    await expect(service.accept(stranger, asked.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.forRide(stranger, 8)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.forRide(driver, 8)).resolves.toMatchObject({ status: 'PENDING' });
    await expect(service.forRide(rider, 8)).resolves.toMatchObject({ status: 'PENDING' });
  });

  it('refuses to open a ride that ended meanwhile', async () => {
    const { service, w } = setup();
    const asked = await service.ask(driver, 8);
    w.ride.status = 'CANCELLED';
    await expect(service.accept(rider, asked.id)).rejects.toThrow('can no longer');
  });
});

describe('share-prompt views', () => {
  const row = (over: Partial<SharePromptRow> = {}): SharePromptRow => ({
    id: 1, ride_id: 8, passenger_id: 31, rider_id: 7, driver_id: 20, status: SharePromptStatus.PENDING,
    solo_fare_paisa: '18050', shared_fare_paisa: '12020', pricing_snapshot: {},
    expires_at: new Date(10_000), responded_at: null, created_at: new Date(0), ...over,
  });

  it('shows a PENDING prompt past its time as EXPIRED', () => {
    expect(effectiveStatus(row(), new Date(9_000))).toBe('PENDING');
    expect(effectiveStatus(row(), new Date(10_000))).toBe('EXPIRED');
    expect(effectiveStatus(row({ status: SharePromptStatus.ACCEPTED }), new Date(20_000))).toBe('ACCEPTED');
  });

  it('counts the seconds left and the saving in Tk', () => {
    expect(toSharePromptView(row(), new Date(4_500))).toMatchObject({ seconds_left: 6, saving_tk: 60.3 });
    expect(toSharePromptView(row(), new Date(11_000)).seconds_left).toBe(0);
  });
});

describe('SharePromptsController', () => {
  const reflector = new Reflector();
  const meta = (key: string, name: keyof SharePromptsController) => reflector.get(key, SharePromptsController.prototype[name]);

  it('lets the driver ask and the rider answer, with idempotency keys where money changes', () => {
    expect(meta(ROLES_KEY, 'ask')).toEqual([Role.DRIVER]);
    expect(meta(ROLES_KEY, 'accept')).toEqual([Role.RIDER]);
    expect(meta(ROLES_KEY, 'decline')).toEqual([Role.RIDER]);
    expect(meta(IDEMPOTENT_KEY, 'ask')).toBe(true);
    expect(meta(IDEMPOTENT_KEY, 'accept')).toBe(true);
  });
});
