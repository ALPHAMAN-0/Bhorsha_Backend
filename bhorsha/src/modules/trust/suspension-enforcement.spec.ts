import { ForbiddenException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { Role } from '../identity/entities/user.entity.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { DriversService } from '../fleet/drivers.service.js';
import { DriverAvailability, DriverVerification } from '../fleet/entities/driver-profile.entity.js';
import type { LedgerService } from '../ledger/ledger.service.js';
import type { DriversService as Drivers } from '../fleet/drivers.service.js';
import type { VehiclesService } from '../fleet/vehicles.service.js';
import { DriverRidesService } from '../trips/driver-rides.service.js';
import { RidesService } from '../trips/rides.service.js';
import { JoinRequestsService } from '../sharing/join-requests.service.js';
import { RouteOffersService } from '../sharing/route-offers.service.js';
import type { CreateRideDto } from '../trips/dto/create-ride.dto.js';
import type { CreateJoinRequestDto } from '../sharing/dto/create-join-request.dto.js';
import type { CreateRouteOfferDto } from '../sharing/dto/create-route-offer.dto.js';

const until = new Date(Date.now() + 3 * 86_400_000);
const SUSPENDED = /suspended until/;

describe('a suspended user is refused the actions that need good standing', () => {
  it('a rider cannot book a ride', async () => {
    const service = Object.create(RidesService.prototype) as RidesService;
    const rider: AuthUser = { id: 5, role: Role.RIDER, suspendedUntil: until };

    await expect(service.createRide(rider, {} as CreateRideDto)).rejects.toThrow(SUSPENDED);
    await expect(service.createRide(rider, {} as CreateRideDto)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a rider cannot ask to join a ride', async () => {
    const service = Object.create(JoinRequestsService.prototype) as JoinRequestsService;
    const rider: AuthUser = { id: 5, role: Role.RIDER, suspendedUntil: until };

    await expect(service.createJoinRequest(rider, {} as CreateJoinRequestDto)).rejects.toThrow(SUSPENDED);
  });

  it('a driver cannot go online, but can go offline', async () => {
    const profile = { userId: 7, verification: DriverVerification.VERIFIED, user: { suspendedUntil: until } };
    const update = vi.fn();
    const ledger = { driverPosition: vi.fn().mockResolvedValue({ canGoOnline: true }) };
    const service = new DriversService(
      { findOne: vi.fn().mockResolvedValue(profile), update } as never,
      ledger as unknown as LedgerService,
      { driverOffline: vi.fn(), record: vi.fn() } as never,
    );

    await expect(service.updateStatus(7, { status: DriverAvailability.ONLINE })).rejects.toThrow(SUSPENDED);
    expect(update).not.toHaveBeenCalled();
    await expect(service.updateStatus(7, { status: DriverAvailability.OFFLINE })).resolves.toMatchObject({
      status: DriverAvailability.OFFLINE,
    });
    expect(update).toHaveBeenCalledOnce();
  });

  function driverRides(user: { suspendedUntil: Date | null }) {
    const findMe = vi.fn().mockResolvedValue({
      status: DriverAvailability.ONLINE,
      lastLat: 23.8,
      lastLng: 90.4,
      user,
    });
    const query = vi.fn().mockResolvedValue([]);
    const createQueryRunner = vi.fn();
    const service = new DriverRidesService(
      { findMe } as unknown as Drivers,
      { typesOf: vi.fn().mockResolvedValue(['CAR']) } as unknown as VehiclesService,
      { query, createQueryRunner } as unknown as DataSource,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { rideChanged: vi.fn() } as never,
      { enabled: false, closeRun: vi.fn().mockResolvedValue([]), notifyWithdrawn: vi.fn() } as never, // dispatch off: the pull model
    );
    return { service, query, createQueryRunner };
  }

  it('a driver cannot accept a ride', async () => {
    const { service, createQueryRunner } = driverRides({ suspendedUntil: until });

    await expect(service.accept(7, 1)).rejects.toThrow(SUSPENDED);
    expect(createQueryRunner).not.toHaveBeenCalled();
  });

  it('a suspended driver sees no open rides, and the query is not even run', async () => {
    const { service, query } = driverRides({ suspendedUntil: until });

    await expect(service.findOpen(7)).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('a driver whose suspension is over sees the open rides again', async () => {
    const { service, query } = driverRides({ suspendedUntil: new Date(Date.now() - 1000) });

    await expect(service.findOpen(7)).resolves.toEqual([]);
    expect(query).toHaveBeenCalledOnce();
  });

  it('a driver cannot create a route offer', async () => {
    const query = vi.fn().mockResolvedValue([{ status: 'ONLINE', suspendedUntil: until }]);
    const runner = {
      connect: vi.fn(),
      startTransaction: vi.fn(),
      commitTransaction: vi.fn(),
      rollbackTransaction: vi.fn(),
      release: vi.fn(),
      query,
    };
    const service = new RouteOffersService({} as Drivers, { createQueryRunner: () => runner } as unknown as DataSource);
    const dto = { fromLat: 1, fromLng: 1, toLat: 2, toLng: 2 } as CreateRouteOfferDto;

    await expect(service.create(7, dto)).rejects.toThrow(SUSPENDED);
    expect(runner.rollbackTransaction).toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });
});
