import { UnprocessableEntityException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { VehicleType } from '../fleet/vehicle-type.js';
import type { FloodRouteCheck } from '../flood/flood-route-check.service.js';
import { Role } from '../identity/entities/user.entity.js';
import type { PricingService } from '../pricing/pricing.service.js';
import { RidesService } from './rides.service.js';
import type { AuthUser } from '../../common/guards/auth-user.js';

const rider: AuthUser = { id: 3, role: Role.RIDER, suspendedUntil: null };
const booking = { origin_lat: 23.75, origin_lng: 90.39, dest_lat: 23.8, dest_lng: 90.42, distance_km: 6.5 };
const REASON = 'Deep water reported on the route near Moghbazar';

/** A flood check that bans BIKE, like an active deep-water zone on the route. */
function setup() {
  const priceTrip = vi.fn().mockResolvedValue({ farePaisa: 100, ceilingPaisa: 200, snapshot: {} });
  const calculateQuote = vi.fn().mockResolvedValue({ vehicle_type: 'BIKE', total_fare_bdt: 90 });
  const floodCheck = {
    availability: vi.fn().mockResolvedValue({
      checked: true,
      offered: [VehicleType.CAR, VehicleType.CNG],
      blocked: { BIKE: REASON },
    }),
    assertOffered: vi.fn(async (type: VehicleType) => {
      if (type === VehicleType.BIKE) {
        throw new UnprocessableEntityException(REASON);
      }
    }),
  };
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query: vi.fn(() => ({ records: [{ id: 8 }] })),
  };
  const service = new RidesService(
    { priceTrip, calculateQuote } as unknown as PricingService,
    { createQueryRunner: () => runner } as unknown as DataSource,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { rideChanged: vi.fn() } as never,
    floodCheck as unknown as FloodRouteCheck,
    { enabled: false, startRun: vi.fn(), closeRun: vi.fn().mockResolvedValue([]), notifyWithdrawn: vi.fn() } as never, // dispatch off
    { enabled: false } as never, // women-only sharing (R16): off
  );
  const internals = service as unknown as Record<string, unknown>;
  internals.releaseWaitingBooking = vi.fn();
  internals.loadRide = vi.fn().mockResolvedValue({ id: 8 });
  return { service, floodCheck, priceTrip, runner };
}

describe('RidesService.getQuote: the flood check (S12)', () => {
  it('lists the offered vehicle types and the reason for a blocked one when both ends are known', async () => {
    const { service, floodCheck } = setup();
    const quote = await service.getQuote(VehicleType.BIKE, 6, false, { lat: 23.75, lng: 90.39 }, { lat: 23.8, lng: 90.42 });
    expect(floodCheck.availability).toHaveBeenCalledWith({ lat: 23.75, lng: 90.39 }, { lat: 23.8, lng: 90.42 });
    expect(quote).toMatchObject({
      total_fare_bdt: 90,
      route_checked: true,
      vehicle_types_offered: ['CAR', 'CNG'],
      blocked: { BIKE: REASON },
    });
  });

  it('offers every type and skips the check without a drop-off', async () => {
    const { service, floodCheck } = setup();
    const quote = await service.getQuote(VehicleType.CAR, 6, false, { lat: 23.75, lng: 90.39 });
    expect(floodCheck.availability).not.toHaveBeenCalled();
    expect(quote).toMatchObject({ route_checked: false, vehicle_types_offered: ['BIKE', 'CAR', 'CNG'], blocked: {} });
  });
});

describe('RidesService.createRide: the flood check (S12)', () => {
  it('refuses a BIKE booking with 422 and the reason, before pricing or writing', async () => {
    const { service, priceTrip, runner } = setup();
    await expect(service.createRide(rider, { ...booking, vehicle_type: VehicleType.BIKE } as never)).rejects.toThrow(REASON);
    expect(priceTrip).not.toHaveBeenCalled();
    expect(runner.startTransaction).not.toHaveBeenCalled();
  });

  it.each([VehicleType.CAR, VehicleType.CNG, undefined])('books a %s on the same route', async (vehicle_type) => {
    const { service, floodCheck } = setup();
    await expect(service.createRide(rider, { ...booking, vehicle_type } as never)).resolves.toEqual({ id: 8 });
    expect(floodCheck.assertOffered).toHaveBeenCalledWith(
      vehicle_type ?? VehicleType.CAR,
      { lat: 23.75, lng: 90.39 },
      { lat: 23.8, lng: 90.42 },
    );
  });
});
