import { UnprocessableEntityException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { VehicleType } from '../fleet/vehicle-type.js';
import {
  CompositeFloodHazardSource,
  type FloodHazard,
  FloodHazardSource,
  ReportedFloodHazardSource,
  ZoneRuleHazardSource,
} from './flood-hazard-source.js';
import type { FloodReportsService } from './flood-reports.service.js';
import { FloodRouteCheck } from './flood-route-check.service.js';
import { StraightLineRoutePlanner } from './route-planner.js';
import { ZoneRuleKind, type ZoneRuleRow } from './zone-rule.js';
import type { ZoneRulesService } from './zone-rules.service.js';

const from = { lat: 23.78, lng: 90.4 };
const to = { lat: 23.78, lng: 90.42 };
const NORTH = (m: number) => m / 111_320;

function pond(metersNorth: number, radiusM = 20, bans = [VehicleType.BIKE]): FloodHazard {
  return {
    source: 'test',
    area: { kind: 'circle', center: { lat: 23.78 + NORTH(metersNorth), lng: 90.41 }, radiusM },
    bans,
    description: 'Moghbazar crossing',
  };
}

function directive(overrides: Partial<ZoneRuleRow> = {}): ZoneRuleRow {
  return {
    id: 9,
    kind: ZoneRuleKind.DIRECTIVE,
    banned_vehicle_types: [VehicleType.BIKE],
    center_lat: '23.780000',
    center_lng: '90.410000',
    radius_m: 100,
    polygon: null,
    starts_at: new Date(Date.now() - 1000),
    ends_at: new Date(Date.now() + 3_600_000),
    reason: 'No motorcycles on the holiday',
    created_by: 1,
    created_at: new Date(),
    updated_at: new Date(),
    removed_at: null,
    removed_by: null,
    ...overrides,
  };
}

function setup(hazards: FloodHazard[] = [], directives: ZoneRuleRow[] = [], corridor?: string) {
  const source: FloodHazardSource = { confirmedHazards: vi.fn(async () => hazards) };
  const activeRows = vi.fn(async () => directives);
  const config = { get: (_k: string, fallback: unknown) => corridor ?? fallback } as unknown as ConfigService;
  const check = new FloodRouteCheck(source, { activeRows } as unknown as ZoneRulesService, new StraightLineRoutePlanner(), config);
  return { check, source, activeRows };
}

describe('FloodRouteCheck.availability: the 50 m corridor (FR-FL-2)', () => {
  it('blocks a BIKE when deep water is on the route, and offers CAR and CNG', async () => {
    const { check } = setup([pond(0)]);
    const result = await check.availability(from, to);
    expect(result.offered).toEqual([VehicleType.CAR, VehicleType.CNG]);
    expect(result.blocked).toEqual({ BIKE: 'Deep water reported on the route near Moghbazar crossing' });
  });

  it('blocks when the water edge is inside the corridor and offers all when outside', async () => {
    // pond edge 40 m from the route (center 60 m, radius 20 m) is inside; 60 m (center 80 m) is outside
    expect((await setup([pond(60)]).check.availability(from, to)).blocked).toHaveProperty('BIKE');
    const outside = await setup([pond(80)]).check.availability(from, to);
    expect(outside.blocked).toEqual({});
    expect(outside.offered).toEqual([VehicleType.BIKE, VehicleType.CAR, VehicleType.CNG]);
  });

  it('counts the exact corridor edge as blocked', async () => {
    expect((await setup([pond(70)]).check.availability(from, to)).blocked).toHaveProperty('BIKE');
  });

  it('blocks water near the pickup or the drop-off point', async () => {
    const atEnd: FloodHazard = {
      source: 't',
      area: { kind: 'circle', center: { lat: 23.78, lng: 90.42 + 0.0002 }, radiusM: 5 },
      bans: [VehicleType.BIKE],
      description: 'the drop-off',
    };
    expect((await setup([atEnd]).check.availability(from, to)).blocked).toHaveProperty('BIKE');
  });

  it('ignores water that is away from the segment end, though near its line', async () => {
    const beyond: FloodHazard = {
      source: 't',
      area: { kind: 'circle', center: { lat: 23.78, lng: 90.43 }, radiusM: 5 },
      bans: [VehicleType.BIKE],
      description: 'far east',
    };
    expect((await setup([beyond]).check.availability(from, to)).blocked).toEqual({});
  });

  it('uses a polygon hazard that the route crosses', async () => {
    const polygon: FloodHazard = {
      source: 't',
      area: {
        kind: 'polygon',
        points: [
          { lat: 23.779, lng: 90.409 },
          { lat: 23.779, lng: 90.411 },
          { lat: 23.781, lng: 90.411 },
          { lat: 23.781, lng: 90.409 },
        ],
      },
      bans: [VehicleType.BIKE],
      description: 'the underpass',
    };
    expect((await setup([polygon]).check.availability(from, to)).blocked.BIKE).toContain('the underpass');
  });

  it('honours FLOOD_CORRIDOR_METERS', async () => {
    const { check } = setup([pond(150)], [], '200');
    expect(check.corridorMeters).toBe(200);
    expect((await check.availability(from, to)).blocked).toHaveProperty('BIKE');
  });

  it('bans every type a hazard names', async () => {
    const { check } = setup([pond(0, 20, [VehicleType.BIKE, VehicleType.CNG])]);
    expect((await check.availability(from, to)).offered).toEqual([VehicleType.CAR]);
  });
});

describe('FloodRouteCheck.availability: directive zone rules (FR-FL-4)', () => {
  it('bans the vehicle type in a DIRECTIVE zone the route crosses, with the rule reason', async () => {
    const { check, activeRows } = setup([], [directive()]);
    const result = await check.availability(from, to);
    expect(result.blocked).toEqual({ BIKE: 'No motorcycles on the holiday' });
    expect(result.offered).toEqual([VehicleType.CAR, VehicleType.CNG]);
    expect(activeRows).toHaveBeenCalledWith(ZoneRuleKind.DIRECTIVE, expect.any(Date));
  });

  it('does not apply the 50 m corridor to a directive: only crossing counts', async () => {
    const near = directive({ center_lat: String(23.78 + NORTH(120)), radius_m: 100 }); // edge 20 m away
    expect((await setup([], [near]).check.availability(from, to)).blocked).toEqual({});
  });

  it('bans only the types the rule names', async () => {
    const result = await setup([], [directive({ banned_vehicle_types: [VehicleType.CNG] })]).check.availability(from, to);
    expect(result.offered).toEqual([VehicleType.BIKE, VehicleType.CAR]);
  });

  it('keeps the first reason when two rules ban the same type', async () => {
    const result = await setup([pond(0)], [directive()]).check.availability(from, to);
    expect(result.blocked.BIKE).toMatch(/^Deep water/);
  });
});

describe('FloodRouteCheck.assertOffered', () => {
  it('refuses a blocked BIKE with 422 and the reason', async () => {
    const { check } = setup([pond(0)]);
    const error = await check.assertOffered(VehicleType.BIKE, from, to).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as UnprocessableEntityException).message).toBe('Deep water reported on the route near Moghbazar crossing');
  });

  it('lets a CAR and a CNG through the same route', async () => {
    const { check } = setup([pond(0)]);
    await expect(check.assertOffered(VehicleType.CAR, from, to)).resolves.toBeUndefined();
    await expect(check.assertOffered(VehicleType.CNG, from, to)).resolves.toBeUndefined();
  });
});

describe('hazard sources', () => {
  it('ZoneRuleHazardSource turns active DEEP_WATER rules into hazards, asking for them at the given time', async () => {
    const row = directive({ id: 4, kind: ZoneRuleKind.DEEP_WATER, reason: 'Bijoy Sarani' });
    const activeRows = vi.fn(async () => [row]);
    const at = new Date('2026-12-08T10:00:00Z');
    const hazards = await new ZoneRuleHazardSource({ activeRows } as unknown as ZoneRulesService).confirmedHazards(at);
    expect(activeRows).toHaveBeenCalledWith(ZoneRuleKind.DEEP_WATER, at);
    expect(hazards).toEqual([
      {
        source: 'zone-rule:4',
        area: { kind: 'circle', center: { lat: 23.78, lng: 90.41 }, radiusM: 100 },
        bans: [VehicleType.BIKE],
        description: 'Bijoy Sarani',
      },
    ]);
  });

  it('the R11 source turns confirmed flood reports into bike bans, and the composite merges both', async () => {
    const at = new Date('2026-07-01T10:00:00Z');
    const confirmedAt = vi.fn(async () => [{ id: 7, lat: '23.780000', lng: '90.410000', note: 'Shantinagar' }]);
    const source = new ReportedFloodHazardSource({ confirmedAt } as unknown as FloodReportsService);
    expect(await source.confirmedHazards(at)).toEqual([
      {
        source: 'report:7',
        area: { kind: 'circle', center: { lat: 23.78, lng: 90.41 }, radiusM: 0 },
        bans: [VehicleType.BIKE],
        description: 'Shantinagar',
      },
    ]);
    expect(confirmedAt).toHaveBeenCalledWith(at);
    const zones = { confirmedHazards: async () => [pond(0)] } as unknown as ZoneRuleHazardSource;
    const reported = { confirmedHazards: async () => [pond(10)] } as unknown as ReportedFloodHazardSource;
    expect(await new CompositeFloodHazardSource(zones, reported).confirmedHazards()).toHaveLength(2);
  });
});
