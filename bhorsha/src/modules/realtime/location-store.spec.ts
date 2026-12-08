import type { Redis } from 'ioredis';
import { VehicleType } from '../fleet/vehicle-type.js';
import {
  type DriverPing,
  geoKey,
  InMemoryLocationStore,
  LASTSEEN_KEY,
  stateKey,
} from './location-store.js';
import { RedisLocationStore } from './redis-location-store.js';

const GULSHAN = { lat: 23.7806, lng: 90.4193 };
const ping = (driverId: number, over: Partial<DriverPing> = {}): DriverPing => ({
  driverId,
  ...GULSHAN,
  at: 0,
  accuracyM: 10,
  rideId: null,
  vehicleTypes: [VehicleType.CAR],
  available: true,
  ...over,
});

describe('InMemoryLocationStore', () => {
  let now: number;
  let store: InMemoryLocationStore;
  beforeEach(() => {
    now = 1_000_000;
    store = new InMemoryLocationStore(() => now);
  });

  it('finds available drivers inside the radius, nearest first, of the right vehicle type', async () => {
    await store.update(ping(1, { lat: 23.7806 + 0.01 })); // about 1.1 km north
    await store.update(ping(2, { lat: 23.7806 + 0.002 })); // about 220 m
    await store.update(ping(3, { lat: 23.7806 + 0.05 })); // about 5.5 km: outside 3 km
    await store.update(ping(4, { vehicleTypes: [VehicleType.BIKE] }));
    const found = await store.nearbyDrivers(VehicleType.CAR, GULSHAN.lat, GULSHAN.lng, 3, 15);
    expect(found.map((d) => d.driverId)).toEqual([2, 1]);
    expect(found[0].distanceKm).toBeCloseTo(0.22, 1);
    expect((await store.nearbyDrivers(VehicleType.BIKE, GULSHAN.lat, GULSHAN.lng, 3, 15)).map((d) => d.driverId)).toEqual([4]);
  });

  it('honours the limit, and a limit of 0 returns nothing', async () => {
    for (let id = 1; id <= 5; id++) {
      await store.update(ping(id, { lat: GULSHAN.lat + id * 0.001 }));
    }
    expect(await store.nearbyDrivers(VehicleType.CAR, GULSHAN.lat, GULSHAN.lng, 5, 2)).toHaveLength(2);
    expect(await store.nearbyDrivers(VehicleType.CAR, GULSHAN.lat, GULSHAN.lng, 5, 0)).toEqual([]);
  });

  it('returns nothing for a vehicle type nobody drives', async () => {
    expect(await store.nearbyDrivers(VehicleType.CNG, GULSHAN.lat, GULSHAN.lng, 5, 10)).toEqual([]);
  });

  it('does not list a driver who is not available (on a ride) and removes them from the sets', async () => {
    await store.update(ping(1));
    await store.update(ping(1, { available: false, rideId: 8 }));
    expect(await store.nearbyDrivers(VehicleType.CAR, GULSHAN.lat, GULSHAN.lng, 3, 15)).toEqual([]);
    expect((await store.getState(1))?.rideId).toBe(8);
  });

  it('moves a driver between sets when their vehicle types change', async () => {
    await store.update(ping(1));
    await store.update(ping(1, { vehicleTypes: [VehicleType.BIKE] }));
    expect(await store.nearbyDrivers(VehicleType.CAR, GULSHAN.lat, GULSHAN.lng, 3, 15)).toEqual([]);
    expect(await store.nearbyDrivers(VehicleType.BIKE, GULSHAN.lat, GULSHAN.lng, 3, 15)).toHaveLength(1);
  });

  it('keeps the state for 15 s, then forgets it', async () => {
    await store.update(ping(1));
    now += 14_999;
    expect(await store.getState(1)).toMatchObject({ driverId: 1, lat: GULSHAN.lat });
    now += 2;
    expect(await store.getState(1)).toBeNull();
    expect(await store.getState(99)).toBeNull();
  });

  it('a new ping renews the state', async () => {
    await store.update(ping(1));
    now += 10_000;
    await store.update(ping(1, { lat: 23.8 }));
    now += 10_000;
    expect((await store.getState(1))?.lat).toBe(23.8);
  });

  it('sweeps drivers not seen for the stale time out of the GEO sets, and only those', async () => {
    await store.update(ping(1));
    now += 10_000;
    await store.update(ping(2));
    now += 6_000; // driver 1 last seen 16 s ago, driver 2 6 s ago
    expect(await store.sweep(15_000)).toEqual([1]);
    expect((await store.nearbyDrivers(VehicleType.CAR, GULSHAN.lat, GULSHAN.lng, 3, 15)).map((d) => d.driverId)).toEqual([2]);
    expect(await store.sweep(15_000)).toEqual([]);
  });

  it('remove forgets a driver at once', async () => {
    await store.update(ping(1));
    await store.remove(1);
    expect(await store.nearbyDrivers(VehicleType.CAR, GULSHAN.lat, GULSHAN.lng, 3, 15)).toEqual([]);
    expect(await store.getState(1)).toBeNull();
  });

  it('close empties it', async () => {
    await store.update(ping(1));
    await store.close();
    expect(await store.getState(1)).toBeNull();
  });
});

/** Records the Redis commands the store sends. */
function fakeRedis(replies: { get?: string | null; geo?: unknown; stale?: string[] } = {}) {
  const piped: unknown[][] = [];
  const pipeline: Record<string, unknown> = {
    exec: vi.fn().mockResolvedValue([]),
  };
  for (const cmd of ['set', 'zadd', 'geoadd', 'zrem', 'del']) {
    pipeline[cmd] = (...args: unknown[]) => {
      piped.push([cmd, ...args]);
      return pipeline;
    };
  }
  const redis = {
    pipeline: () => pipeline,
    get: vi.fn().mockResolvedValue(replies.get ?? null),
    call: vi.fn().mockResolvedValue(replies.geo ?? []),
    zrangebyscore: vi.fn().mockResolvedValue(replies.stale ?? []),
    quit: vi.fn().mockResolvedValue('OK'),
  };
  return { redis: redis as unknown as Redis, mock: redis, piped };
}

describe('RedisLocationStore', () => {
  it('writes the state with a 15 s TTL, the last-seen score and the GEO sets per README §10', async () => {
    const { redis, piped } = fakeRedis();
    await new RedisLocationStore(redis, () => 5000).update(ping(7, { vehicleTypes: [VehicleType.CAR, VehicleType.CNG] }));
    expect(piped).toContainEqual(['set', stateKey(7), expect.stringContaining('"driverId":7'), 'EX', 15]);
    expect(piped).toContainEqual(['zadd', LASTSEEN_KEY, 5000, '7']);
    expect(piped).toContainEqual(['geoadd', 'drivers:geo:car', GULSHAN.lng, GULSHAN.lat, '7']);
    expect(piped).toContainEqual(['geoadd', 'drivers:geo:cng', GULSHAN.lng, GULSHAN.lat, '7']);
    expect(piped).toContainEqual(['zrem', 'drivers:geo:bike', '7']);
  });

  it('keeps an unavailable driver out of every GEO set', async () => {
    const { redis, piped } = fakeRedis();
    await new RedisLocationStore(redis).update(ping(7, { available: false }));
    expect(piped.filter(([cmd]) => cmd === 'geoadd')).toEqual([]);
    expect(piped.filter(([cmd]) => cmd === 'zrem')).toHaveLength(3);
  });

  it('searches the GEO set of the vehicle type, nearest first', async () => {
    const { redis, mock } = fakeRedis({ geo: [['5', '0.2134'], ['9', '1.5']] });
    const found = await new RedisLocationStore(redis).nearbyDrivers(VehicleType.CNG, 23.78, 90.41, 3, 15);
    expect(found).toEqual([
      { driverId: 5, distanceKm: 0.2134 },
      { driverId: 9, distanceKm: 1.5 },
    ]);
    expect(mock.call).toHaveBeenCalledWith(
      'GEOSEARCH', 'drivers:geo:cng', 'FROMLONLAT', '90.41', '23.78', 'BYRADIUS', '3', 'km', 'ASC', 'COUNT', '15', 'WITHDIST',
    );
  });

  it('does not search with a limit below 1', async () => {
    const { redis, mock } = fakeRedis();
    expect(await new RedisLocationStore(redis).nearbyDrivers(VehicleType.CAR, 1, 1, 3, 0)).toEqual([]);
    expect(mock.call).not.toHaveBeenCalled();
  });

  it('reads the state back, or null when the key expired', async () => {
    const state = { driverId: 3, lat: 1, lng: 2, at: 3, accuracyM: null, rideId: null, available: true };
    expect(await new RedisLocationStore(fakeRedis({ get: JSON.stringify(state) }).redis).getState(3)).toEqual(state);
    expect(await new RedisLocationStore(fakeRedis().redis).getState(3)).toBeNull();
  });

  it('sweeps the stale members of lastseen out of lastseen and every GEO set', async () => {
    const { redis, mock, piped } = fakeRedis({ stale: ['4', '8'] });
    const removed = await new RedisLocationStore(redis, () => 100_000).sweep(15_000);
    expect(removed).toEqual([4, 8]);
    expect(mock.zrangebyscore).toHaveBeenCalledWith(LASTSEEN_KEY, '-inf', '(85000');
    expect(piped).toContainEqual(['zrem', LASTSEEN_KEY, '4', '8']);
    for (const type of Object.values(VehicleType)) {
      expect(piped).toContainEqual(['zrem', geoKey(type), '4', '8']);
    }
  });

  it('a sweep with nothing stale sends no write', async () => {
    const { redis, piped } = fakeRedis();
    expect(await new RedisLocationStore(redis).sweep()).toEqual([]);
    expect(piped).toEqual([]);
  });

  it('remove clears the state, lastseen and the GEO sets; close quits', async () => {
    const { redis, piped, mock } = fakeRedis();
    const store = new RedisLocationStore(redis);
    await store.remove(6);
    expect(piped).toContainEqual(['del', stateKey(6)]);
    expect(piped).toContainEqual(['zrem', LASTSEEN_KEY, '6']);
    await store.close();
    expect(mock.quit).toHaveBeenCalled();
  });
});
