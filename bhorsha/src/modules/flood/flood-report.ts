import { VehicleType } from '../fleet/vehicle-type.js';
import type { FloodHazard } from './flood-hazard-source.js';

/**
 * Flood reports (R11, FR-FL-1/3, README §15 "Confirmation rule"): the rule and the views. The
 * service reads the rows; what counts as confirmed is decided here only.
 */

/** A report stops by itself after 3 hours (FR-FL-3). */
export const REPORT_HOURS = 3;
/** Votes are taken in the report's first hour only: the 60-minute confirmation window. */
export const VOTE_WINDOW_MINUTES = 60;
/** Votes count only from people within 500 m of the water. */
export const VOTE_RADIUS_M = 500;
/** 3 distinct people, net of denials, confirm a report. The reporter is the first of them. */
export const CONFIRMATIONS_NEEDED = 3;
/** A trusted reporter: a driver with no active strikes and at least this many trips. */
export const TRUSTED_MIN_TRIPS = 100;
/** A new report closer than this to a live one is refused: vote on that one instead. */
export const DUPLICATE_RADIUS_M = 100;
/** The water is a point: the corridor check's 50 m buffer is the area around it. */
export const HAZARD_RADIUS_M = 0;

export enum FloodVote {
  CONFIRM = 'CONFIRM',
  DENY = 'DENY',
}

export interface FloodReportRow {
  id: number;
  reporter_id: number;
  lat: string;
  lng: string;
  note: string | null;
  trusted: boolean;
  expires_at: Date;
  removed_at: Date | null;
  removed_by: number | null;
  removal_reason: string | null;
  created_at: Date;
  /** Counted by the query: confirm and deny votes. */
  confirms: number;
  denies: number;
  /** Set by the queries that know who is asking. */
  my_vote?: FloodVote | null;
  distance_m?: number | null;
}

/** The report's columns and its vote counts; `fr` is flood_reports. */
export const REPORT_WITH_VOTES_SQL = `
  fr.*,
  (SELECT count(*) FILTER (WHERE v.vote = 'CONFIRM') FROM flood_votes v WHERE v.report_id = fr.id)::int AS confirms,
  (SELECT count(*) FILTER (WHERE v.vote = 'DENY') FROM flood_votes v WHERE v.report_id = fr.id)::int AS denies`;

/** The reporter, plus confirmations, minus denials. */
export const netConfirmations = (row: Pick<FloodReportRow, 'confirms' | 'denies'>): number =>
  1 + row.confirms - row.denies;

/** Confirmed: one trusted reporter, or 3 people net of denials. */
export const isConfirmed = (row: Pick<FloodReportRow, 'trusted' | 'confirms' | 'denies'>): boolean =>
  row.trusted || netConfirmations(row) >= CONFIRMATIONS_NEEDED;

/** Removed, or past its 3 hours. */
export const isLive = (row: Pick<FloodReportRow, 'removed_at' | 'expires_at'>, now = new Date()): boolean =>
  !row.removed_at && new Date(row.expires_at).getTime() > now.getTime();

export const votingClosesAt = (row: Pick<FloodReportRow, 'created_at'>): Date =>
  new Date(new Date(row.created_at).getTime() + VOTE_WINDOW_MINUTES * 60_000);

/** Where the rider app says the water is: the reporter's note, or the point. */
export const placeOf = (row: Pick<FloodReportRow, 'note' | 'lat' | 'lng'>): string =>
  row.note ?? `${Number(row.lat).toFixed(4)}, ${Number(row.lng).toFixed(4)}`;

/** A confirmed report as a hazard for the corridor check: no bikes near it (README §15 step 3). */
export const toFloodHazard = (row: FloodReportRow): FloodHazard => ({
  source: `report:${row.id}`,
  area: { kind: 'circle', center: { lat: Number(row.lat), lng: Number(row.lng) }, radiusM: HAZARD_RADIUS_M },
  bans: [VehicleType.BIKE],
  description: placeOf(row),
});

/** What riders and drivers see: no reporter id, only whether it is their own and their vote. */
export function toFloodReportView(row: FloodReportRow, viewerId: number, now = new Date()) {
  return {
    id: row.id,
    lat: Number(row.lat),
    lng: Number(row.lng),
    note: row.note,
    confirmed: isConfirmed(row),
    confirmations: netConfirmations(row),
    confirmations_needed: CONFIRMATIONS_NEEDED,
    denials: row.denies,
    trusted_reporter: row.trusted,
    mine: row.reporter_id === viewerId,
    my_vote: row.my_vote ?? null,
    voting_open: isLive(row, now) && votingClosesAt(row).getTime() > now.getTime(),
    distance_m: row.distance_m ?? null,
    created_at: row.created_at,
    expires_at: row.expires_at,
  };
}

/** What staff see: who reported it and why it was removed. */
export function toStaffFloodReportView(row: FloodReportRow, now = new Date()) {
  const { mine: _mine, my_vote: _myVote, ...shared } = toFloodReportView(row, -1, now);
  return {
    ...shared,
    reporter_id: row.reporter_id,
    confirms: row.confirms,
    active: isLive(row, now),
    removed_at: row.removed_at,
    removed_by: row.removed_by,
    removal_reason: row.removal_reason,
  };
}
