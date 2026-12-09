import { ForbiddenException } from '@nestjs/common';
import { ROLES_KEY } from '../../common/decorators/roles.decorator.js';
import type { DriversService } from '../fleet/drivers.service.js';
import { Role } from '../identity/entities/user.entity.js';
import {
  DispatchInspectorController,
  DispatchOffersController,
  DispatchRetryController,
} from './dispatch.controller.js';
import type { DispatchService } from './dispatch.service.js';
import { AttemptsQueryDto } from './dto/attempts-query.dto.js';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

describe('the inspector endpoints are for Support and Admin only', () => {
  it('requires the ADMIN or SUPPORT role on the whole controller', () => {
    expect(Reflect.getMetadata(ROLES_KEY, DispatchInspectorController)).toEqual([Role.ADMIN, Role.SUPPORT]);
  });

  it('leaves the driver and rider endpoints to their own checks (no staff role)', () => {
    expect(Reflect.getMetadata(ROLES_KEY, DispatchOffersController)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, DispatchRetryController)).toBeUndefined();
  });

  it('passes the filters and the cursor to the service', async () => {
    const attempts = vi.fn().mockResolvedValue({ data: [], meta: { limit: 20, nextCursor: null } });
    const controller = new DispatchInspectorController({ attempts, rideDispatch: vi.fn() } as unknown as DispatchService);
    const query = Object.assign(new AttemptsQueryDto(), { rideId: 4, status: 'EXPIRED' as const, cursor: 9 });
    await controller.attempts(query);
    expect(attempts).toHaveBeenCalledWith(query);
  });
});

describe('the driver endpoints', () => {
  const dispatch = { myOffers: vi.fn().mockResolvedValue([{ offerId: 1 }]), decline: vi.fn().mockResolvedValue({ status: 'DECLINED' }) };
  const drivers = (ok: boolean) =>
    ({ findMe: ok ? vi.fn().mockResolvedValue({}) : vi.fn().mockRejectedValue(new ForbiddenException('Only drivers')) }) as unknown as DriversService;

  it('show a driver their open offers', async () => {
    const controller = new DispatchOffersController(dispatch as unknown as DispatchService, drivers(true));
    expect(await controller.mine(20)).toEqual([{ offerId: 1 }]);
    expect(dispatch.myOffers).toHaveBeenCalledWith(20);
  });

  it('refuse a rider (not a driver) on both endpoints', async () => {
    const controller = new DispatchOffersController(dispatch as unknown as DispatchService, drivers(false));
    await expect(controller.mine(3)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.decline(3, 1)).rejects.toBeInstanceOf(ForbiddenException);
    expect(dispatch.decline).not.toHaveBeenCalled();
  });

  it('decline the offer for the calling driver', async () => {
    const controller = new DispatchOffersController(dispatch as unknown as DispatchService, drivers(true));
    await controller.decline(20, 5);
    expect(dispatch.decline).toHaveBeenCalledWith(20, 5);
  });
});

describe('AttemptsQueryDto', () => {
  const check = async (plain: object) => validate(plainToInstance(AttemptsQueryDto, plain));

  it('accepts no filters, and all of them', async () => {
    expect(await check({})).toEqual([]);
    expect(await check({ rideId: '4', driverId: '7', status: 'WITHDRAWN', limit: '50', cursor: '12' })).toEqual([]);
  });

  it('defaults to 20 rows', () => {
    expect(plainToInstance(AttemptsQueryDto, {}).limit).toBe(20);
  });

  it.each([
    { status: 'LOST' },
    { limit: '0' },
    { limit: '101' },
    { rideId: 'abc' },
    { driverId: '0' },
    { cursor: '-1' },
    { cursor: '1.5' },
  ])('refuses %j', async (plain) => {
    expect((await check(plain)).length).toBeGreaterThan(0);
  });
});
