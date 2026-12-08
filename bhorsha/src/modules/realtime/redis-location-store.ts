import type { Redis } from 'ioredis';
import { VehicleType } from '../fleet/vehicle-type.js';
import {
  type DriverPing,
  type DriverState,
  geoKey,
  LASTSEEN_KEY,
  type LocationStore,
  type NearbyDriver,
  STATE_TTL_SECONDS,
  stateKey,
} from './location-store.js';

const ALL_TYPES = Object.values(VehicleType);

/** The LocationStore on Redis (README §10). Several API instances share it. */
export class RedisLocationStore implements LocationStore {
  constructor(
    private readonly redis: Redis,
    private readonly now: () => number = () => Date.now(),
    private readonly defaultStaleMs = STATE_TTL_SECONDS * 1000,
  ) {}

  async update(ping: DriverPing): Promise<void> {
    const state: DriverState = {
      driverId: ping.driverId,
      lat: ping.lat,
      lng: ping.lng,
      at: ping.at,
      accuracyM: ping.accuracyM,
      rideId: ping.rideId,
      available: ping.available,
    };
    const id = String(ping.driverId);
    const pipeline = this.redis.pipeline();
    pipeline.set(stateKey(ping.driverId), JSON.stringify(state), 'EX', STATE_TTL_SECONDS);
    pipeline.zadd(LASTSEEN_KEY, this.now(), id);
    for (const type of ALL_TYPES) {
      if (ping.available && ping.vehicleTypes.includes(type)) {
        pipeline.geoadd(geoKey(type), ping.lng, ping.lat, id);
      } else {
        pipeline.zrem(geoKey(type), id); // a GEO set is a sorted set
      }
    }
    await pipeline.exec();
  }

  async remove(driverId: number): Promise<void> {
    const id = String(driverId);
    const pipeline = this.redis.pipeline();
    pipeline.del(stateKey(driverId));
    pipeline.zrem(LASTSEEN_KEY, id);
    for (const type of ALL_TYPES) {
      pipeline.zrem(geoKey(type), id);
    }
    await pipeline.exec();
  }

  async getState(driverId: number): Promise<DriverState | null> {
    const raw = await this.redis.get(stateKey(driverId));
    return raw ? (JSON.parse(raw) as DriverState) : null;
  }

  async nearbyDrivers(
    vehicleType: VehicleType,
    lat: number,
    lng: number,
    radiusKm: number,
    limit: number,
  ): Promise<NearbyDriver[]> {
    if (limit < 1) {
      return [];
    }
    const rows = (await this.redis.call(
      'GEOSEARCH',
      geoKey(vehicleType),
      'FROMLONLAT',
      String(lng),
      String(lat),
      'BYRADIUS',
      String(radiusKm),
      'km',
      'ASC',
      'COUNT',
      String(limit),
      'WITHDIST',
    )) as [string, string][];
    return rows.map(([member, distance]) => ({ driverId: Number(member), distanceKm: Number(distance) }));
  }

  async sweep(staleMs = this.defaultStaleMs): Promise<number[]> {
    const stale = await this.redis.zrangebyscore(LASTSEEN_KEY, '-inf', `(${this.now() - staleMs}`);
    if (stale.length === 0) {
      return [];
    }
    const pipeline = this.redis.pipeline();
    pipeline.zrem(LASTSEEN_KEY, ...stale);
    for (const type of ALL_TYPES) {
      pipeline.zrem(geoKey(type), ...stale);
    }
    await pipeline.exec();
    return stale.map(Number);
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}
