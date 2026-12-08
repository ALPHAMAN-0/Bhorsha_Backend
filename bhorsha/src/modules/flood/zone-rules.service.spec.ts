import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator.js';
import { ROLES_KEY } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { VehicleType } from '../fleet/vehicle-type.js';
import { Role } from '../identity/entities/user.entity.js';
import type { CreateZoneRuleDto } from './dto/create-zone-rule.dto.js';
import { toPublicZoneView, ZoneRuleKind, type ZoneRuleRow } from './zone-rule.js';
import { ZoneRulesController } from './zone-rules.controller.js';
import { ZoneRulesService } from './zone-rules.service.js';

const admin: AuthUser = { id: 1, role: Role.ADMIN, suspendedUntil: null };
const HOUR = 3_600_000;

function row(overrides: Partial<ZoneRuleRow> = {}): ZoneRuleRow {
  return {
    id: 5,
    kind: ZoneRuleKind.DEEP_WATER,
    banned_vehicle_types: [VehicleType.BIKE],
    center_lat: '23.780000',
    center_lng: '90.410000',
    radius_m: 100,
    polygon: null,
    starts_at: new Date(Date.now() - 1000),
    ends_at: new Date(Date.now() + HOUR),
    reason: 'Waterlogged',
    created_by: 1,
    created_at: new Date(),
    updated_at: new Date(),
    removed_at: null,
    removed_by: null,
    ...overrides,
  };
}

function setup(rows: ZoneRuleRow[][] = [[row()]], hours?: string) {
  const query = vi.fn();
  for (const result of rows) {
    query.mockResolvedValueOnce(result);
  }
  query.mockResolvedValue([row()]);
  const config = { get: (_k: string, fallback: unknown) => hours ?? fallback } as unknown as ConfigService;
  return { service: new ZoneRulesService({ query } as unknown as DataSource, config), query };
}

const circle = { center_lat: 23.78, center_lng: 90.41, radius_m: 100, reason: 'Waterlogged' };
const dto = (extra: Partial<CreateZoneRuleDto>) => ({ kind: ZoneRuleKind.DEEP_WATER, ...circle, ...extra }) as CreateZoneRuleDto;
const triangle = [
  { lat: 23.78, lng: 90.4 },
  { lat: 23.78, lng: 90.41 },
  { lat: 23.79, lng: 90.405 },
];

describe('ZoneRulesService.create', () => {
  it('makes a DEEP_WATER rule that bans BIKE for 3 hours by default', async () => {
    const { service, query } = setup();
    const before = Date.now();
    await service.create(admin, dto({}));
    const [, params] = query.mock.calls[0];
    expect(params[0]).toBe('DEEP_WATER');
    expect(params[1]).toEqual(['BIKE']);
    const [startsAt, endsAt] = [params[6] as Date, params[7] as Date];
    expect(startsAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(endsAt.getTime() - startsAt.getTime()).toBe(3 * HOUR);
    expect(params[9]).toBe(1);
  });

  it('uses DEEP_WATER_DEFAULT_HOURS when set', async () => {
    const { service, query } = setup([[row()]], '1.5');
    await service.create(admin, dto({}));
    const [, params] = query.mock.calls[0];
    expect((params[7] as Date).getTime() - (params[6] as Date).getTime()).toBe(1.5 * HOUR);
  });

  it('keeps the vehicle types and window it is given', async () => {
    const { service, query } = setup();
    const ends = new Date(Date.now() + 5 * HOUR).toISOString();
    await service.create(admin, dto({ kind: ZoneRuleKind.DIRECTIVE, vehicle_types: [VehicleType.BIKE, VehicleType.CNG], ends_at: ends }));
    const [, params] = query.mock.calls[0];
    expect(params[1]).toEqual(['BIKE', 'CNG']);
    expect((params[7] as Date).toISOString()).toBe(ends);
  });

  it('stores a polygon as JSON', async () => {
    const { service, query } = setup();
    await service.create(admin, {
      kind: ZoneRuleKind.DEEP_WATER,
      polygon: triangle,
      reason: 'Underpass',
    } as CreateZoneRuleDto);
    expect(JSON.parse(query.mock.calls[0][1][5])).toEqual(triangle);
  });

  it.each([
    ['both a circle and a polygon', { polygon: triangle }],
    ['a half circle', { radius_m: undefined }],
    ['no area', { center_lat: undefined, center_lng: undefined, radius_m: undefined }],
  ])('refuses %s with 400', async (_name, extra) => {
    const { service, query } = setup();
    await expect(service.create(admin, dto(extra as Partial<CreateZoneRuleDto>))).rejects.toThrow(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses a polygon whose edges cross', async () => {
    const bowTie = [
      { lat: 0, lng: 0 },
      { lat: 1, lng: 1 },
      { lat: 0, lng: 1 },
      { lat: 1, lng: 0 },
    ];
    const { service } = setup();
    await expect(
      service.create(admin, { kind: ZoneRuleKind.DEEP_WATER, polygon: bowTie, reason: 'x y z' } as CreateZoneRuleDto),
    ).rejects.toThrow('simple');
  });

  it('needs vehicle_types and ends_at for a DIRECTIVE', async () => {
    const { service } = setup();
    const ends_at = new Date(Date.now() + HOUR).toISOString();
    await expect(service.create(admin, dto({ kind: ZoneRuleKind.DIRECTIVE, ends_at }))).rejects.toThrow('vehicle_types is required');
    await expect(
      service.create(admin, dto({ kind: ZoneRuleKind.DIRECTIVE, vehicle_types: [VehicleType.BIKE] })),
    ).rejects.toThrow('ends_at is required');
  });

  it('refuses an end before the start and an end in the past', async () => {
    const { service } = setup();
    const now = Date.now();
    await expect(
      service.create(admin, dto({ starts_at: new Date(now + 2 * HOUR).toISOString(), ends_at: new Date(now + HOUR).toISOString() })),
    ).rejects.toThrow('after starts_at');
    await expect(
      service.create(admin, dto({ starts_at: new Date(now - 3 * HOUR).toISOString(), ends_at: new Date(now - HOUR).toISOString() })),
    ).rejects.toThrow('in the future');
  });
});

describe('ZoneRulesService time windows', () => {
  it('asks for rules in force at a time: not removed, started and not ended', async () => {
    const { service, query } = setup([[]]);
    const at = new Date('2026-12-08T10:00:00Z');
    await service.activeRows(ZoneRuleKind.DEEP_WATER, at);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('removed_at IS NULL AND starts_at <= $1 AND ends_at > $1');
    expect(params).toEqual([at, 'DEEP_WATER']);
  });

  it('the list filters live rules in SQL, so an expired rule is not active', async () => {
    const { service, query } = setup([[], [{ total: 0 } as never]]);
    await service.list({ page: 1, limit: 10, active: true } as never);
    expect(query.mock.calls[0][0]).toContain('starts_at <= now() AND ends_at > now()');
    expect(query.mock.calls[0][1].slice(0, 2)).toEqual([true, null]);
  });

  it('the public list leaves out staff ids', async () => {
    const view = toPublicZoneView(row());
    expect(view).not.toHaveProperty('created_by');
    expect(view).not.toHaveProperty('removed_by');
    expect(view.area).toEqual({ kind: 'circle', center: { lat: 23.78, lng: 90.41 }, radiusM: 100 });
    const { service } = setup([[row({ id: 1 }), row({ id: 2 })]]);
    expect(await service.listActivePublic()).toHaveLength(2);
  });
});

describe('ZoneRulesService.update and remove', () => {
  it('404 for a missing rule', async () => {
    const { service } = setup([[]]);
    await expect(service.remove(admin, 99)).rejects.toThrow(NotFoundException);
  });

  it('refuses an empty change with 400', async () => {
    const { service } = setup();
    await expect(service.update(5, {})).rejects.toThrow('at least one field');
  });

  it('refuses to change a removed rule with 409', async () => {
    const { service } = setup([[row({ removed_at: new Date(), removed_by: 1 })]]);
    await expect(service.update(5, { reason: 'Still bad' })).rejects.toThrow(ConflictException);
  });

  it('keeps what is not sent', async () => {
    const { service, query } = setup([[row()], [[row({ reason: 'Still bad' })], 1]] as never);
    await service.update(5, { reason: 'Still bad' });
    const params = query.mock.calls[1][1];
    expect(params[1]).toEqual(['BIKE']);
    expect(params[4]).toBe('Still bad');
  });

  it('removes softly: stamps removed_at and removed_by, never deletes', async () => {
    const { service, query } = setup([[row()], [[row({ removed_at: new Date(), removed_by: 1, active: false })], 1]] as never);
    const view = await service.remove(admin, 5);
    expect(query.mock.calls[1][0]).toContain('UPDATE zone_rules SET removed_at = now()');
    expect(query.mock.calls[1][0]).not.toContain('DELETE');
    expect(view.removed_by).toBe(1);
    expect(view.active).toBe(false);
  });

  it('409 when removed twice', async () => {
    const { service } = setup([[row()], [[], 0]] as never);
    await expect(service.remove(admin, 5)).rejects.toThrow(ConflictException);
  });
});

describe('ZoneRulesController permissions', () => {
  const reflector = new Reflector();
  const proto = ZoneRulesController.prototype;
  const roles = (name: keyof ZoneRulesController) => reflector.get<Role[] | undefined>(ROLES_KEY, proto[name]);

  it.each(['create', 'list', 'findOne', 'update', 'remove'] as const)('%s is for Admin and Support only', (name) => {
    expect(roles(name)).toEqual([Role.ADMIN, Role.SUPPORT]);
  });

  it('active is public and has no role limit', () => {
    expect(reflector.get<boolean>(IS_PUBLIC_KEY, proto.active)).toBe(true);
    expect(roles('active')).toBeUndefined();
  });
});

describe('ZoneRulesService.update: the window is checked only when it changes', () => {
  it('lets an expired rule get a new reason', async () => {
    const expired = row({ starts_at: new Date(Date.now() - 3 * HOUR), ends_at: new Date(Date.now() - HOUR) });
    const { service } = setup([[expired], [[expired], 1]] as never);
    await expect(service.update(5, { reason: 'Corrected note' })).resolves.toBeDefined();
  });

  it('still refuses a new ends_at in the past', async () => {
    const { service } = setup([[row({ starts_at: new Date(Date.now() - 3 * HOUR) })]]);
    await expect(service.update(5, { ends_at: new Date(Date.now() - HOUR).toISOString() })).rejects.toThrow(
      'ends_at must be in the future',
    );
  });
});
