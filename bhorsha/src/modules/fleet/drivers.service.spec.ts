import { UnprocessableEntityException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { LedgerService } from '../ledger/ledger.service.js';
import type { LocationService } from '../realtime/location.service.js';
import { DriversService } from './drivers.service.js';
import { DriverAvailability, DriverProfile, DriverVerification } from './entities/driver-profile.entity.js';

const NOW = Date.parse('2026-12-08T10:00:00Z');

function setup(profile: Partial<DriverProfile> = {}) {
  const found = {
    userId: 5,
    status: DriverAvailability.ONLINE,
    verification: DriverVerification.VERIFIED,
    lastLat: null,
    lastLng: null,
    lastLocationAt: null,
    ...profile,
  } as DriverProfile;
  const update = vi.fn().mockResolvedValue(undefined);
  const record = vi.fn().mockResolvedValue(undefined);
  const driverOffline = vi.fn().mockResolvedValue(undefined);
  const service = new DriversService(
    { findOne: vi.fn().mockResolvedValue(found), update } as unknown as Repository<DriverProfile>,
    { driverPosition: vi.fn().mockResolvedValue({ canGoOnline: true }) } as unknown as LedgerService,
    { record, driverOffline } as unknown as LocationService,
  );
  return { service, update, record, driverOffline };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('DriversService.updateLocation', () => {
  it('saves the location as before (lat and lng only: the old driver app) and then publishes it', async () => {
    const { service, update, record } = setup();
    const result = await service.updateLocation(5, { lat: 23.78, lng: 90.4 });
    expect(update).toHaveBeenCalledWith({ userId: 5 }, { lastLat: 23.78, lastLng: 90.4, lastLocationAt: new Date(NOW) });
    expect(result).toMatchObject({ lastLat: 23.78, lastLng: 90.4 });
    expect(record).toHaveBeenCalledWith({
      driverId: 5,
      status: DriverAvailability.ONLINE,
      lat: 23.78,
      lng: 90.4,
      accuracyM: undefined,
      at: new Date(NOW),
    });
  });

  it('passes the accuracy on', async () => {
    const { service, record } = setup();
    await service.updateLocation(5, { lat: 23.78, lng: 90.4, accuracyM: 12 });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ accuracyM: 12 }));
  });

  it('refuses an accuracy worse than 50 m and saves nothing', async () => {
    const { service, update, record } = setup();
    await expect(service.updateLocation(5, { lat: 23.78, lng: 90.4, accuracyM: 80 })).rejects.toThrow(UnprocessableEntityException);
    expect(update).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('refuses a mock location', async () => {
    const { service, update } = setup();
    await expect(service.updateLocation(5, { lat: 23.78, lng: 90.4, isMock: true })).rejects.toThrow('Mock');
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses an impossible speed against the last saved point', async () => {
    const { service, update } = setup({ lastLat: 23.78, lastLng: 90.4, lastLocationAt: new Date(NOW - 10_000) });
    await expect(service.updateLocation(5, { lat: 23.9, lng: 90.4 })).rejects.toThrow(/Impossible speed/);
    expect(update).not.toHaveBeenCalled();
  });

  it('accepts a normal move from the last saved point', async () => {
    const { service, update } = setup({ lastLat: 23.78, lastLng: 90.4, lastLocationAt: new Date(NOW - 10_000) });
    await service.updateLocation(5, { lat: 23.781, lng: 90.4 });
    expect(update).toHaveBeenCalled();
  });

  it('takes a far point after a long silence', async () => {
    const { service, update } = setup({ lastLat: 23.78, lastLng: 90.4, lastLocationAt: new Date(NOW - 600_000) });
    await service.updateLocation(5, { lat: 23.9, lng: 90.4 });
    expect(update).toHaveBeenCalled();
  });
});

describe('DriversService.updateStatus', () => {
  it('takes the driver out of the live sets when going offline', async () => {
    const { service, driverOffline } = setup();
    await service.updateStatus(5, { status: DriverAvailability.OFFLINE });
    expect(driverOffline).toHaveBeenCalledWith(5);
  });

  it('does not when going online', async () => {
    const { service, driverOffline } = setup({ status: DriverAvailability.OFFLINE });
    await service.updateStatus(5, { status: DriverAvailability.ONLINE });
    expect(driverOffline).not.toHaveBeenCalled();
  });
});
