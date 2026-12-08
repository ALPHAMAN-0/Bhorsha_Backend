import type { VehicleType } from '../fleet/vehicle-type.js';
import { haversineKm } from './gps-filter.js';

/** Injection token of the LocationStore (Redis with REDIS_URL, in memory without). */
export const LOCATION_STORE = 'LOCATION_STORE';

/** driver:{id}:state lives this long without a new ping (README §10). */
export const STATE_TTL_SECONDS = 15;
/** The lastseen sweeper runs this often. */
export const SWEEP_EVERY_MS = 5000;

export interface DriverPing {
  driverId: number;
  lat: number;
  lng: number;
  /** Epoch ms of the ping. */
  at: number;
  accuracyM: number | null;
  /** The driver's active ride, if any. */
  rideId: number | null;
  /** The driver's vehicle types: the GEO sets they belong to while available. */
  vehicleTypes: VehicleType[];
  /** ONLINE with no active ride: only then is the driver in a GEO set. */
  available: boolean;
}

export interface DriverState {
  driverId: number;
  lat: number;
  lng: number;
  at: number;
  accuracyM: number | null;
  rideId: number | null;
  available: boolean;
}

export interface NearbyDriver {
  driverId: number;
  distanceKm: number;
}

/**
 * Where live driver locations are kept (README §10). Two implementations: Redis and memory.
 * Keys in Redis: drivers:geo:{bike|car|cng}, driver:{id}:state (15 s TTL), drivers:lastseen.
 */
export interface LocationStore {
  /** Saves a ping: the state (with its TTL), the last-seen time and the GEO membership. */
  update(ping: DriverPing): Promise<void>;
  /** Takes a driver out of every GEO set (offline, or on a ride). */
  remove(driverId: number): Promise<void>;
  /** The last state, or null when it expired. */
  getState(driverId: number): Promise<DriverState | null>;
  /** Available drivers of this vehicle type within the radius, nearest first. */
  nearbyDrivers(
    vehicleType: VehicleType,
    lat: number,
    lng: number,
    radiusKm: number,
    limit: number,
  ): Promise<NearbyDriver[]>;
  /** Removes drivers not seen for staleMs from the GEO sets. Returns their ids. */
  sweep(staleMs?: number): Promise<number[]>;
  close(): Promise<void>;
}

export const geoKey = (type: VehicleType) => `drivers:geo:${type.toLowerCase()}`;
export const stateKey = (driverId: number) => `driver:${driverId}:state`;
export const LASTSEEN_KEY = 'drivers:lastseen';

/** Used with no REDIS_URL: one instance, nothing survives a restart. */
export class InMemoryLocationStore implements LocationStore {
  private readonly geo = new Map<VehicleType, Map<number, { lat: number; lng: number }>>();
  private readonly states = new Map<number, { state: DriverState; expiresAt: number }>();
  private readonly lastSeen = new Map<number, number>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly defaultStaleMs = STATE_TTL_SECONDS * 1000,
  ) {}

  async update(ping: DriverPing): Promise<void> {
    this.states.set(ping.driverId, {
      state: {
        driverId: ping.driverId,
        lat: ping.lat,
        lng: ping.lng,
        at: ping.at,
        accuracyM: ping.accuracyM,
        rideId: ping.rideId,
        available: ping.available,
      },
      expiresAt: this.now() + STATE_TTL_SECONDS * 1000,
    });
    this.lastSeen.set(ping.driverId, this.now());
    await this.remove(ping.driverId, false);
    if (ping.available) {
      for (const type of ping.vehicleTypes) {
        const set = this.geo.get(type) ?? new Map();
        set.set(ping.driverId, { lat: ping.lat, lng: ping.lng });
        this.geo.set(type, set);
      }
    }
  }

  async remove(driverId: number, forget = true): Promise<void> {
    for (const set of this.geo.values()) {
      set.delete(driverId);
    }
    if (forget) {
      this.lastSeen.delete(driverId);
      this.states.delete(driverId);
    }
  }

  async getState(driverId: number): Promise<DriverState | null> {
    const entry = this.states.get(driverId);
    if (!entry || entry.expiresAt <= this.now()) {
      this.states.delete(driverId);
      return null;
    }
    return entry.state;
  }

  async nearbyDrivers(
    vehicleType: VehicleType,
    lat: number,
    lng: number,
    radiusKm: number,
    limit: number,
  ): Promise<NearbyDriver[]> {
    const found: NearbyDriver[] = [];
    for (const [driverId, point] of this.geo.get(vehicleType) ?? []) {
      const distanceKm = haversineKm({ lat, lng }, point);
      if (distanceKm <= radiusKm) {
        found.push({ driverId, distanceKm });
      }
    }
    return found.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, Math.max(0, limit));
  }

  async sweep(staleMs = this.defaultStaleMs): Promise<number[]> {
    const cutoff = this.now() - staleMs;
    const stale = [...this.lastSeen].filter(([, seen]) => seen < cutoff).map(([id]) => id);
    for (const id of stale) {
      await this.remove(id);
    }
    return stale;
  }

  async close(): Promise<void> {
    this.geo.clear();
    this.states.clear();
    this.lastSeen.clear();
  }
}
