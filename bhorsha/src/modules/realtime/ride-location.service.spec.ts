import { NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { Role } from '../identity/entities/user.entity.js';
import type { LocationService } from './location.service.js';
import type { RideAccess, RideAccessService } from './ride-access.service.js';
import { RideLocationService } from './ride-location.service.js';

const NOW = Date.parse('2026-12-08T10:00:30Z');
const ride = (over: Partial<RideAccess> = {}): RideAccess => ({
  rideId: 8,
  status: 'IN_PROGRESS',
  version: 4,
  driverId: 20,
  isDriver: false,
  isPassenger: false,
  ...over,
});
const user = (id: number, role: Role) => ({ id, role, suspendedUntil: null });

function setup(access: RideAccess | null, live: unknown = null, profile: unknown[] = []) {
  const find = vi.fn().mockResolvedValue(access);
  const stateOf = vi.fn().mockResolvedValue(live);
  const query = vi.fn().mockResolvedValue(profile);
  const service = new RideLocationService(
    { find } as unknown as RideAccessService,
    { stateOf } as unknown as LocationService,
    { query } as unknown as DataSource,
  );
  return { service, find, stateOf, query };
}

const LIVE = { lat: 23.78, lng: 90.4, at: NOW - 12_000 };

describe('RideLocationService.lastKnown', () => {
  it('gives a passenger the driver position and its age', async () => {
    const { service } = setup(ride({ isPassenger: true }), LIVE);
    expect(await service.lastKnown(user(3, Role.RIDER), 8, NOW)).toEqual({
      rideId: 8,
      rideStatus: 'IN_PROGRESS',
      rideVersion: 4,
      driverId: 20,
      lat: 23.78,
      lng: 90.4,
      at: new Date(NOW - 12_000).toISOString(),
      ageSeconds: 12,
    });
  });

  it('gives only the driver position, nothing about riders', async () => {
    const { service } = setup(ride({ isPassenger: true }), LIVE);
    const view = await service.lastKnown(user(3, Role.RIDER), 8, NOW);
    expect(Object.keys(view).sort()).toEqual(['ageSeconds', 'at', 'driverId', 'lat', 'lng', 'rideId', 'rideStatus', 'rideVersion']);
  });

  it('lets the ride driver and staff read it', async () => {
    expect(await setup(ride({ isDriver: true }), LIVE).service.lastKnown(user(20, Role.DRIVER), 8, NOW)).toMatchObject({ rideId: 8 });
    for (const role of [Role.SUPPORT, Role.ADMIN]) {
      expect(await setup(ride(), LIVE).service.lastKnown(user(2, role), 8, NOW)).toMatchObject({ rideId: 8 });
    }
  });

  it('answers a stranger exactly like a missing ride', async () => {
    const stranger = setup(ride(), LIVE);
    const missing = setup(null, LIVE);
    for (const [who, s] of [['stranger', stranger], ['missing', missing]] as const) {
      await expect(s.service.lastKnown(user(4, Role.RIDER), 8, NOW), who).rejects.toThrow(new NotFoundException('Ride 8 not found'));
    }
    expect(stranger.stateOf).not.toHaveBeenCalled();
  });

  it('refuses another driver who is not on the ride', async () => {
    await expect(setup(ride(), LIVE).service.lastKnown(user(21, Role.DRIVER), 8, NOW)).rejects.toThrow(NotFoundException);
  });

  it('is 404 while the ride has no driver', async () => {
    const { service } = setup(ride({ driverId: null, isPassenger: true }), LIVE);
    await expect(service.lastKnown(user(3, Role.RIDER), 8, NOW)).rejects.toThrow('no driver yet');
  });

  it('falls back to the last position in the database when the live state expired', async () => {
    const at = new Date(NOW - 40_000);
    const { service, query } = setup(ride({ isPassenger: true }), null, [{ lat: 23.7, lng: 90.3, at }]);
    const view = await service.lastKnown(user(3, Role.RIDER), 8, NOW);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('driver_profiles'), [20]);
    expect(view).toMatchObject({ lat: 23.7, lng: 90.3, ageSeconds: 40 });
  });

  it('is 404 when the driver never sent a location', async () => {
    const empty = [{ lat: null, lng: null, at: null }];
    await expect(setup(ride({ isPassenger: true }), null, empty).service.lastKnown(user(3, Role.RIDER), 8, NOW)).rejects.toThrow(
      'not sent a location',
    );
    await expect(setup(ride({ isPassenger: true }), null, []).service.lastKnown(user(3, Role.RIDER), 8, NOW)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('never reports a negative age (clock skew)', async () => {
    const { service } = setup(ride({ isPassenger: true }), { ...LIVE, at: NOW + 5000 });
    expect((await service.lastKnown(user(3, Role.RIDER), 8, NOW)).ageSeconds).toBe(0);
  });
});
