import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { DriversService } from '../fleet/drivers.service.js';
import { DriverAvailability } from '../fleet/entities/driver-profile.entity.js';
import type { VehiclesService } from '../fleet/vehicles.service.js';
import type { OfferView } from '../dispatch/offer-view.js';
import { CancellationPolicy } from './cancellation-policy.js';
import { DriverRidesService } from './driver-rides.service.js';

const offer: OfferView = {
  offerId: 7, rideId: 8, round: 1, sequence: 1, mode: 'SEQUENTIAL', priority: false,
  expiresAt: '2026-12-08T10:00:12.000Z', expiresInSeconds: 12, vehicleType: 'CAR', isShared: false, seatsFree: 0,
  destinationArea: { lat: 23.79, lng: 90.42, approximate: true }, tripDistanceKm: 6.5, predictedMinutes: 17,
  fareTk: 185.5, pickupDistanceKm: 1.23, pickupEtaSeconds: 222,
};

function setup(opts: { dispatchOn?: boolean; hasOffer?: boolean; profile?: object; home?: { lat: number; lng: number } } = {}) {
  const { dispatchOn = true, hasOffer = true, profile = {} } = opts;
  const query = vi.fn((sql: string, _params?: unknown[]) => {
    if (sql.includes('FROM rides') && sql.includes('FOR UPDATE')) {
      return [{ id: 8, status: 'REQUESTED', vehicleType: 'CAR', driverId: null, version: 1 }];
    }
    if (sql.includes('FROM vehicles')) {
      return [{ id: 5 }];
    }
    if (sql.includes("SET status = 'ACCEPTED'")) {
      return { records: [{ rideId: 8, status: 'ACCEPTED' }] };
    }
    return [];
  });
  const runner = {
    connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(), release: vi.fn(),
    query,
  };
  const dispatch = {
    enabled: dispatchOn,
    myOffers: vi.fn().mockResolvedValue([offer]),
    claimOffer: hasOffer
      ? vi.fn().mockResolvedValue(7)
      : vi.fn().mockRejectedValue(new ConflictException('This ride is not offered to you (any more)')),
    markAccepted: vi.fn().mockResolvedValue([{ offerId: 9, driverId: 31, rideId: 8, reason: 'TAKEN' }]),
    notifyWithdrawn: vi.fn(),
  };
  const dataSource = { createQueryRunner: () => runner, query: vi.fn().mockResolvedValue([]) };
  const service = new DriverRidesService(
    { findMe: vi.fn().mockResolvedValue({ status: DriverAvailability.ONLINE, lastLat: null, lastLng: null, ...profile }) } as unknown as DriversService,
    { typesOf: vi.fn().mockResolvedValue(['CAR']) } as unknown as VehiclesService,
    dataSource as unknown as DataSource,
    {} as never,
    {} as never,
    {} as never,
    new CancellationPolicy({ get: () => undefined } as unknown as ConfigService),
    { rideChanged: vi.fn() } as never,
    dispatch as never,
    { destinationOf: vi.fn().mockResolvedValue(opts.home ?? null) } as never,
  );
  return { service, dispatch, query, dataSource };
}

describe('DriverRidesService.accept with dispatch on (S10)', () => {
  it('needs an open offer: without one it is a 409 and nothing is accepted', async () => {
    const { service, query } = setup({ hasOffer: false });
    await expect(service.accept(20, 8)).rejects.toBeInstanceOf(ConflictException);
    expect(query.mock.calls.some(([sql]) => sql.includes("SET status = 'ACCEPTED'"))).toBe(false);
  });

  it('accepts, marks the offer accepted and tells the drivers whose offers were withdrawn', async () => {
    const { service, dispatch } = setup();
    const accepted = await service.accept(20, 8);
    expect(accepted).toMatchObject({ rideId: 8, status: 'ACCEPTED' });
    expect(dispatch.claimOffer).toHaveBeenCalledWith(expect.anything(), 8, 20);
    expect(dispatch.markAccepted).toHaveBeenCalledWith(expect.anything(), 8, 20, 7);
    expect(dispatch.notifyWithdrawn).toHaveBeenCalledWith([{ offerId: 9, driverId: 31, rideId: 8, reason: 'TAKEN' }]);
  });

  it('lifts the 10-minute booking window: the offer expiry is the guard', async () => {
    const { service, query } = setup();
    await service.accept(20, 8);
    const accept = query.mock.calls.find(([sql]) => sql.includes("SET status = 'ACCEPTED'"));
    expect(accept?.[1]).toEqual([8, 20, 5, 1, '36500 days']);
  });

  it('keeps the 10-minute window and needs no offer with dispatch off', async () => {
    const { service, dispatch, query } = setup({ dispatchOn: false });
    await service.accept(20, 8);
    expect(dispatch.claimOffer).not.toHaveBeenCalled();
    expect(dispatch.markAccepted).not.toHaveBeenCalled();
    const accept = query.mock.calls.find(([sql]) => sql.includes("SET status = 'ACCEPTED'"));
    expect(accept?.[1]).toEqual([8, 20, 5, 1, '10 minutes']);
  });
});

describe('DriverRidesService.findOpen with dispatch on (S10)', () => {
  it('lists only the rides offered to the driver, in the shape of the driver app, with the offer', async () => {
    const { service, dataSource } = setup();
    const open = await service.findOpen(20);
    expect(open).toEqual([
      { rideId: 8, vehicleType: 'CAR', isShared: false, seatsFree: 0, fareTk: 185.5, distanceKm: 1.23, offer },
    ]);
    expect(dataSource.query).not.toHaveBeenCalled(); // not the pull query
  });

  it('needs no location of the driver: the offers come from dispatch', async () => {
    const { service } = setup({ profile: { lastLat: null, lastLng: null } });
    await expect(service.findOpen(20)).resolves.toHaveLength(1);
  });

  it('still needs the driver to be online', async () => {
    const { service } = setup({ profile: { status: DriverAvailability.OFFLINE } });
    await expect(service.findOpen(20)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('shows a suspended driver nothing', async () => {
    const { service, dispatch } = setup({
      profile: { user: { suspendedUntil: new Date(Date.now() + 3_600_000) } },
    });
    expect(await service.findOpen(20)).toEqual([]);
    expect(dispatch.myOffers).not.toHaveBeenCalled();
  });

  it('with dispatch off it is the pull list: it needs the driver location and queries nearby rides', async () => {
    const { service, dataSource } = setup({ dispatchOn: false });
    await expect(service.findOpen(20)).rejects.toBeInstanceOf(ConflictException);
    const withLocation = setup({ dispatchOn: false, profile: { lastLat: 23.78, lastLng: 90.4 } });
    await withLocation.service.findOpen(20);
    expect(withLocation.dataSource.query).toHaveBeenCalledTimes(1);
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});

describe('DriverRidesService.findOpen with heading home on (R8)', () => {
  const north = {
    rideId: 8, vehicleType: 'CAR', isShared: false, seatsFree: 0, farePaisa: '18550', distanceKm: '0.50',
    pickupLat: '23.780000', pickupLng: '90.400000', dropLat: '23.830000', dropLng: '90.400000',
  };
  const south = { ...north, rideId: 9, dropLat: '23.730000' };
  const pull = (home?: { lat: number; lng: number }) => {
    const ctx = setup({ dispatchOn: false, profile: { lastLat: 23.78, lastLng: 90.4 }, home });
    ctx.dataSource.query.mockResolvedValue([north, south]);
    return ctx;
  };

  it('lists every nearby request while heading home is off, without the coordinates', async () => {
    const open = await pull().service.findOpen(20);
    expect(open.map((r) => r.rideId)).toEqual([8, 9]);
    expect(open[0]).toEqual({ rideId: 8, vehicleType: 'CAR', isShared: false, seatsFree: 0, distanceKm: 0.5, fareTk: 185.5 });
  });

  it('keeps only the requests towards home while it is on', async () => {
    const open = await pull({ lat: 23.9, lng: 90.4 }).service.findOpen(20);
    expect(open.map((r) => r.rideId)).toEqual([8]);
  });
});
