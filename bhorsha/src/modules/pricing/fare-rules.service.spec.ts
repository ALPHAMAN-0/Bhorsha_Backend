import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { VehicleType } from '../fleet/vehicle-type.js';
import { Role } from '../identity/entities/user.entity.js';
import { FareRule } from './entities/fare-rule.entity.js';
import { FareRulesService } from './fare-rules.service.js';

const admin: AuthUser = { id: 1, role: Role.ADMIN, suspendedUntil: null };
const NOW = new Date('2026-11-19T10:00:00Z');

function carRule(overrides: Partial<FareRule> = {}): FareRule {
  return {
    id: 2,
    vehicleType: VehicleType.CAR,
    basePaisa: 8000,
    perKmPaisa: 3000,
    perMinPaisa: 100,
    baseDistanceM: 2000,
    ceilingBasePaisa: 8500,
    ceilingPerKmPaisa: 3400,
    shareDiscountBps: 2500,
    effectiveFrom: NOW,
    effectiveTo: null,
    updatedBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const CHANGED_AT = new Date('2026-12-01T09:00:00Z');

function setup() {
  const rules = {
    findAndCount: vi.fn().mockResolvedValue([[carRule()], 1]),
  };
  const manager = {
    findOne: vi.fn(),
    update: vi.fn(),
    create: vi.fn((_entity: unknown, values: Partial<FareRule>) => values),
    save: vi.fn((values: Partial<FareRule>) =>
      Promise.resolve({ ...carRule(), ...values, id: 7, createdAt: CHANGED_AT, updatedAt: CHANGED_AT }),
    ),
  };
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query: vi.fn().mockResolvedValue([{ now: CHANGED_AT }]),
    manager,
  };
  const dataSource = { createQueryRunner: () => runner };
  return {
    service: new FareRulesService(rules as never, dataSource as never),
    rules,
    manager,
    runner,
  };
}

describe('FareRulesService', () => {
  it('lists only the current version of each rule, in id order', async () => {
    const { service, rules } = setup();
    const result = await service.list({ page: 1, limit: 10 });
    const options = rules.findAndCount.mock.calls[0][0];
    expect(options).toMatchObject({ order: { id: 'ASC' }, skip: 0, take: 10 });
    expect(options.where).toHaveProperty('effectiveTo');
    expect(result.meta).toEqual({ page: 1, limit: 10, total: 1 });
  });

  it('shows amounts in Tk, the discount in percent and the version dates', async () => {
    const { service } = setup();
    const result = await service.list({ page: 1, limit: 10 });
    expect(result.data[0]).toMatchObject({
      baseTk: 80,
      perKmTk: 30,
      perMinTk: 1,
      ceilingBaseTk: 85,
      ceilingPerKmTk: 34,
      shareDiscountPercent: 25,
      effectiveFrom: NOW,
      effectiveTo: null,
    });
    expect(result.data[0]).not.toHaveProperty('basePaisa');
  });

  describe('history', () => {
    it('lists every version, newest first, for one vehicle type', async () => {
      const { service, rules } = setup();
      await service.history({ page: 2, limit: 5, vehicleType: VehicleType.CAR });
      expect(rules.findAndCount).toHaveBeenCalledWith({
        where: { vehicleType: VehicleType.CAR },
        order: { effectiveFrom: 'DESC', id: 'DESC' },
        skip: 5,
        take: 5,
      });
    });

    it('lists every type when none is given, closed versions included', async () => {
      const { service, rules } = setup();
      rules.findAndCount.mockResolvedValue([
        [carRule({ id: 7 }), carRule({ id: 2, effectiveTo: CHANGED_AT })],
        2,
      ]);
      const result = await service.history({ page: 1, limit: 10 });
      expect(rules.findAndCount).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));
      expect(result.data.map((r) => r.effectiveTo)).toEqual([null, CHANGED_AT]);
    });
  });

  describe('update (a change makes a new version)', () => {
    it('refuses an empty change', async () => {
      const { service } = setup();
      await expect(service.update(admin, 2, {})).rejects.toBeInstanceOf(BadRequestException);
    });

    it('answers 404 for an unknown rule', async () => {
      const { service, manager, runner } = setup();
      manager.findOne.mockResolvedValue(null);
      await expect(service.update(admin, 9, { baseTk: 80 })).rejects.toBeInstanceOf(NotFoundException);
      expect(runner.rollbackTransaction).toHaveBeenCalled();
    });

    it('refuses a version that was already replaced with 409 and names the current one', async () => {
      const { service, manager } = setup();
      manager.findOne
        .mockResolvedValueOnce(carRule({ id: 2, effectiveTo: CHANGED_AT }))
        .mockResolvedValueOnce(carRule({ id: 7 }));
      const attempt = service.update(admin, 2, { baseTk: 80 });
      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await attempt.catch((error: ConflictException) => {
        expect(error.getResponse()).toMatchObject({ currentId: 7 });
      });
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('refuses a rate above the legal ceiling with 409 and says which, changing nothing', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(carRule());

      const attempt = service.update(admin, 2, { perKmTk: 34.01 });

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await attempt.catch((error: ConflictException) => {
        expect(error.getResponse()).toEqual({
          message: 'Fare is above the legal ceiling',
          details: [{ field: 'perKmTk', max: 34 }],
        });
      });
      expect(manager.update).not.toHaveBeenCalled();
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('takes the change time from the clock, never earlier than the version it closes', async () => {
      const { service, manager, runner } = setup();
      manager.findOne.mockResolvedValue(carRule());

      await service.update(admin, 2, { baseTk: 85 });

      const [sql, params] = runner.query.mock.calls[0];
      expect(sql).toContain('GREATEST(clock_timestamp(), $1::timestamptz)');
      expect(params).toEqual([carRule().effectiveFrom]);
    });

    it('closes the current row and inserts the new version in one transaction', async () => {
      const { service, manager, runner } = setup();
      manager.findOne.mockResolvedValue(carRule());

      const result = await service.update(admin, 2, { baseTk: 85 });

      expect(manager.update).toHaveBeenCalledWith(FareRule, { id: 2 }, { effectiveTo: CHANGED_AT });
      expect(manager.create).toHaveBeenCalledWith(
        FareRule,
        expect.objectContaining({
          vehicleType: VehicleType.CAR,
          basePaisa: 8500,
          perKmPaisa: 3000,
          perMinPaisa: 100,
          ceilingBasePaisa: 8500,
          ceilingPerKmPaisa: 3400,
          shareDiscountBps: 2500,
          effectiveFrom: CHANGED_AT,
          effectiveTo: null,
          updatedBy: 1,
        }),
      );
      expect(result).toMatchObject({ id: 7, baseTk: 85, effectiveFrom: CHANGED_AT, effectiveTo: null, updatedBy: 1 });
      expect(runner.startTransaction).toHaveBeenCalledTimes(1);
      expect(runner.commitTransaction).toHaveBeenCalledTimes(1);
      expect(runner.rollbackTransaction).not.toHaveBeenCalled();
    });

    it('rolls the close back when the insert fails', async () => {
      const { service, manager, runner } = setup();
      manager.findOne.mockResolvedValue(carRule());
      manager.save.mockRejectedValue(new Error('ck_fare_rules_within_ceiling'));
      await expect(service.update(admin, 2, { baseTk: 85 })).rejects.toThrow('ck_fare_rules_within_ceiling');
      expect(runner.rollbackTransaction).toHaveBeenCalled();
      expect(runner.commitTransaction).not.toHaveBeenCalled();
    });

    it('stores Tk and percent as paisa and basis points, and can change the per-minute rate', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(carRule());

      await service.update(admin, 2, { perKmTk: 0.29, perMinTk: 1.5, shareDiscountPercent: 12.5 });

      expect(manager.create).toHaveBeenCalledWith(
        FareRule,
        expect.objectContaining({ basePaisa: 8000, perKmPaisa: 29, perMinPaisa: 150, shareDiscountBps: 1250 }),
      );
    });

    it('accepts a per-minute rate of 0 (the per-minute part off)', async () => {
      const { service, manager } = setup();
      manager.findOne.mockResolvedValue(carRule());
      await service.update(admin, 2, { perMinTk: 0 });
      expect(manager.create).toHaveBeenCalledWith(FareRule, expect.objectContaining({ perMinPaisa: 0 }));
    });
  });
});
