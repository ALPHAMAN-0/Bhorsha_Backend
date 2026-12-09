import { VehicleType } from '../fleet/vehicle-type.js';
import type { Area, GeoPoint } from './geometry.js';

/** DIRECTIVE: a regulatory rule (a holiday motorcycle ban). DEEP_WATER: a confirmed flooded spot. */
export enum ZoneRuleKind {
  DIRECTIVE = 'DIRECTIVE',
  DEEP_WATER = 'DEEP_WATER',
}

/** README §15: a deep-water report expires after 3 hours, so a DEEP_WATER zone rule does too by default. */
export const DEFAULT_DEEP_WATER_HOURS = 3;
/** The vehicle a DEEP_WATER rule bans when none is named (README §15: "don't offer bike"). */
export const DEFAULT_DEEP_WATER_BANS: VehicleType[] = [VehicleType.BIKE];

/** A zone_rules row as raw SQL returns it. */
export interface ZoneRuleRow {
  id: number;
  kind: ZoneRuleKind;
  banned_vehicle_types: VehicleType[];
  center_lat: string | null;
  center_lng: string | null;
  radius_m: number | null;
  polygon: GeoPoint[] | null;
  starts_at: Date;
  ends_at: Date;
  reason: string;
  created_by: number;
  created_at: Date;
  updated_at: Date;
  removed_at: Date | null;
  removed_by: number | null;
  /** Computed by the query: live at this moment. */
  active?: boolean;
}

/** The area of a row: its circle or its polygon. */
export function rowArea(row: Pick<ZoneRuleRow, 'center_lat' | 'center_lng' | 'radius_m' | 'polygon'>): Area {
  if (row.polygon) {
    return { kind: 'polygon', points: row.polygon.map((p) => ({ lat: Number(p.lat), lng: Number(p.lng) })) };
  }
  return {
    kind: 'circle',
    center: { lat: Number(row.center_lat), lng: Number(row.center_lng) },
    radiusM: Number(row.radius_m),
  };
}

/** The full view for staff. */
export function toZoneRuleView(row: ZoneRuleRow) {
  return {
    id: row.id,
    kind: row.kind,
    vehicle_types: row.banned_vehicle_types,
    center_lat: row.center_lat === null ? null : Number(row.center_lat),
    center_lng: row.center_lng === null ? null : Number(row.center_lng),
    radius_m: row.radius_m,
    polygon: row.polygon,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    reason: row.reason,
    active: row.active ?? (row.removed_at === null && row.starts_at <= new Date() && row.ends_at > new Date()),
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    removed_at: row.removed_at,
    removed_by: row.removed_by,
  };
}

/** What a rider app needs to draw a zone: no staff ids. */
export function toPublicZoneView(row: ZoneRuleRow) {
  return {
    id: row.id,
    kind: row.kind,
    vehicle_types: row.banned_vehicle_types,
    area: rowArea(row),
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    reason: row.reason,
  };
}
