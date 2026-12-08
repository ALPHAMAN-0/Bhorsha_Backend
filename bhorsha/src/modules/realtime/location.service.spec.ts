import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { VehicleType } from '../fleet/vehicle-type.js';
import { BREADCRUMB_EVERY_MS, LocationService } from './location.service.js';
import { InMemoryLocationStore } from './location-store.js';
import type { RealtimeService } from './realtime.service.js';

function setup(context: { types?: string[]; rides?: { id: number; status: string }[] } = {}) {
  const query = vi.fn((sql: string, _params?: unknown[]) =>
    sql.includes('INSERT INTO ride_breadcrumbs')
      ? []
      : [{ types: context.types ?? ['CAR'], rides: context.rides ?? [] }],
  );
  const driverLocation = vi.fn();
  const store = new InMemoryLocationStore();
  const service = new LocationService(
    store,
    { driverLocation } as unknown as RealtimeService,
    { query } as unknown as DataSource,
    { get: () => undefined } as unknown as ConfigService,
  );
  const crumbs = () => query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO ride_breadcrumbs'));
  return { service, store, driverLocation, query, crumbs };
}

const T0 = new Date('2026-12-08T10:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

describe('LocationService.record', () => {
  it('puts an idle online driver in the GEO set of their vehicle type, and tells only ops', async () => {
    const { service, driverLocation } = setup();
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: T0 });
    expect(await service.nearbyDrivers(VehicleType.CAR, 23.78, 90.4, 1, 10)).toEqual([{ driverId: 5, distanceKm: 0 }]);
    expect(await service.stateOf(5)).toMatchObject({ driverId: 5, rideId: null, available: true });
    expect(driverLocation).toHaveBeenCalledWith(5, [], 23.78, 90.4, T0);
  });

  it('keeps an offline driver out of the GEO sets', async () => {
    const { service } = setup();
    await service.record({ driverId: 5, status: 'OFFLINE', lat: 23.78, lng: 90.4 });
    expect(await service.nearbyDrivers(VehicleType.CAR, 23.78, 90.4, 1, 10)).toEqual([]);
  });

  it('keeps a driver on a ride out of the GEO sets and sends the position to that ride', async () => {
    const { service, driverLocation } = setup({ rides: [{ id: 8, status: 'ACCEPTED' }] });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: T0 });
    expect(await service.nearbyDrivers(VehicleType.CAR, 23.78, 90.4, 1, 10)).toEqual([]);
    expect(await service.stateOf(5)).toMatchObject({ rideId: 8, available: false });
    expect(driverLocation).toHaveBeenCalledWith(5, [8], 23.78, 90.4, T0);
  });

  it('puts a driver with two vehicle types in both sets', async () => {
    const { service } = setup({ types: ['CAR', 'CNG'] });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4 });
    expect(await service.nearbyDrivers(VehicleType.CNG, 23.78, 90.4, 1, 10)).toHaveLength(1);
    expect(await service.nearbyDrivers(VehicleType.BIKE, 23.78, 90.4, 1, 10)).toHaveLength(0);
  });

  it('writes a breadcrumb only while the ride is IN_PROGRESS, at most every 15 s', async () => {
    const { service, crumbs } = setup({ rides: [{ id: 8, status: 'IN_PROGRESS' }] });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: at(0) });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: at(4) });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: at(8) });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: at(BREADCRUMB_EVERY_MS / 1000) });
    expect(crumbs()).toHaveLength(2);
    expect(crumbs()[0][1]).toEqual([8, 5, 23.78, 90.4, at(0)]);
  });

  it('keeps a separate breadcrumb clock per driver', async () => {
    const { service, crumbs } = setup({ rides: [{ id: 8, status: 'IN_PROGRESS' }] });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 1, lng: 1, at: at(0) });
    await service.record({ driverId: 6, status: 'ONLINE', lat: 1, lng: 1, at: at(1) });
    expect(crumbs()).toHaveLength(2);
  });

  it('writes no breadcrumb before pickup (ACCEPTED, ARRIVED) or without a ride', async () => {
    for (const rides of [[{ id: 8, status: 'ACCEPTED' }], [{ id: 8, status: 'ARRIVED' }], []]) {
      const { service, crumbs } = setup({ rides });
      await service.record({ driverId: 5, status: 'ONLINE', lat: 1, lng: 1 });
      expect(crumbs()).toHaveLength(0);
    }
  });

  it('never throws, so a store or database failure cannot fail the PUT', async () => {
    const { service, query } = setup();
    query.mockRejectedValue(new Error('db down'));
    await expect(service.record({ driverId: 5, status: 'ONLINE', lat: 1, lng: 1 })).resolves.toBeUndefined();
  });
});

describe('LocationService breadcrumb clock', () => {
  const clocks = (service: LocationService) => (service as unknown as { lastCrumb: Map<number, number> }).lastCrumb;

  it('forgets the driver once there is no ride in progress, so the map cannot grow forever', async () => {
    const riding = setup({ rides: [{ id: 8, status: 'IN_PROGRESS' }] });
    await riding.service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: T0 });
    expect(clocks(riding.service).has(5)).toBe(true);
    riding.query.mockImplementation((sql: string) => (sql.includes('INSERT') ? [] : [{ types: ['CAR'], rides: [] }]));
    await riding.service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: at(5) });
    expect(clocks(riding.service).size).toBe(0);
  });

  it('forgets a driver who is not yet on the trip (ACCEPTED) as well', async () => {
    const { service } = setup({ rides: [{ id: 8, status: 'ACCEPTED' }] });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: T0 });
    expect(clocks(service).size).toBe(0);
  });

  it('forgets the driver when they go offline', async () => {
    const { service } = setup({ rides: [{ id: 8, status: 'IN_PROGRESS' }] });
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4, at: T0 });
    await service.driverOffline(5);
    expect(clocks(service).size).toBe(0);
  });
});

describe('LocationService.sweep and driverOffline', () => {
  it('removes drivers who stopped pinging from the GEO sets', async () => {
    const { service, store } = setup();
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4 });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
    try {
      expect(await service.sweep()).toEqual([5]);
    } finally {
      vi.restoreAllMocks();
    }
    expect(await store.nearbyDrivers(VehicleType.CAR, 23.78, 90.4, 1, 10)).toEqual([]);
  });

  it('driverOffline removes the driver at once and never throws', async () => {
    const { service, store } = setup();
    await service.record({ driverId: 5, status: 'ONLINE', lat: 23.78, lng: 90.4 });
    await service.driverOffline(5);
    expect(await store.nearbyDrivers(VehicleType.CAR, 23.78, 90.4, 1, 10)).toEqual([]);
    vi.spyOn(store, 'remove').mockRejectedValue(new Error('redis down'));
    await expect(service.driverOffline(5)).resolves.toBeUndefined();
  });
});
