import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Page } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { assertNotSuspended } from '../../common/suspension.js';
import { inTransaction, type Tx } from '../../common/transaction.js';
import { Role } from '../identity/entities/user.entity.js';
import { straightLineMeters } from '../trips/trip-views.js';
import type {
  CreateFloodReportDto,
  FloodReportsQueryDto,
  NearbyFloodReportsQueryDto,
  RemoveFloodReportDto,
  VoteFloodReportDto,
} from './dto/flood-report.dto.js';
import {
  DUPLICATE_RADIUS_M,
  type FloodReportRow,
  isConfirmed,
  isLive,
  REPORT_HOURS,
  REPORT_WITH_VOTES_SQL,
  toFloodReportView,
  toStaffFloodReportView,
  TRUSTED_MIN_TRIPS,
  VOTE_RADIUS_M,
  VOTE_WINDOW_MINUTES,
  votingClosesAt,
} from './flood-report.js';

/** One new report at a time across the API, so two people at the same puddle make one report. */
const NEW_REPORT_LOCK = 0x466c_6f6f;
const METERS_PER_DEG_LAT = 111_320;
const MAX_NEARBY = 100;
const LIVE_SQL = `fr.removed_at IS NULL AND fr.expires_at > now()`;

/** Metres from ($1, $2) to the report, in SQL (haversine). */
const DISTANCE_SQL = `round(6371000 * 2 * asin(sqrt(
    power(sin(radians(fr.lat - $1) / 2), 2)
  + cos(radians($1)) * cos(radians(fr.lat)) * power(sin(radians(fr.lng - $2) / 2), 2))))::int`;

const NEAREST_LIVE_SQL = `
SELECT * FROM (SELECT fr.id, ${DISTANCE_SQL} AS distance_m FROM flood_reports fr WHERE ${LIVE_SQL}) x
 WHERE distance_m <= $3 ORDER BY distance_m LIMIT 1`;

const TRUSTED_SQL = `
SELECT NOT EXISTS (SELECT 1 FROM strikes WHERE user_id = $1 AND status = 'ACTIVE' AND expires_at > now())
       AND (SELECT count(*) FROM rides WHERE driver_id = $1 AND status = 'COMPLETED') >= $2 AS trusted`;

const NEARBY_SQL = `
SELECT * FROM (
  SELECT ${REPORT_WITH_VOTES_SQL}, mv.vote AS my_vote, ${DISTANCE_SQL} AS distance_m
    FROM flood_reports fr
    LEFT JOIN flood_votes mv ON mv.report_id = fr.id AND mv.voter_id = $3
   WHERE ${LIVE_SQL}
     AND fr.lat BETWEEN $1::numeric - $5 AND $1::numeric + $5
     AND fr.lng BETWEEN $2::numeric - $6 AND $2::numeric + $6
) x
 WHERE distance_m <= $4
 ORDER BY distance_m, id
 LIMIT ${MAX_NEARBY}`;

/**
 * Flood reports (R11, FR-FL-1/3, README §15): riders and drivers report deep water where they
 * are; people within 500 m confirm or deny it in its first hour. A confirmed report (3 people net
 * of denials, or one trusted driver) blocks bikes on routes that pass within 50 m of it, through
 * ReportedFloodHazardSource, until it expires after 3 hours or an Admin removes it as false.
 * Expiry and confirmation are worked out when asked, not by a job.
 */
@Injectable()
export class FloodReportsService {
  constructor(private readonly dataSource: DataSource) {}

  async report(user: AuthUser, dto: CreateFloodReportDto) {
    return inTransaction(this.dataSource, async (tx) => {
      await this.assertInGoodStanding(tx, user.id);
      await tx.rows('SELECT pg_advisory_xact_lock($1)', [NEW_REPORT_LOCK]);
      const near = await tx.one<{ id: number; distance_m: number }>(NEAREST_LIVE_SQL, [dto.lat, dto.lng, DUPLICATE_RADIUS_M]);
      if (near) {
        throw new ConflictException(
          `Deep water is already reported ${near.distance_m} m from here (report ${near.id}): confirm that one instead`,
        );
      }
      const trusted = user.role === Role.DRIVER && (await this.isTrusted(tx, user.id));
      const row = await tx.one<FloodReportRow>(
        `INSERT INTO flood_reports (reporter_id, lat, lng, note, trusted, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))
         RETURNING *, 0 AS confirms, 0 AS denies`,
        [user.id, dto.lat, dto.lng, dto.note ?? null, trusted, REPORT_HOURS],
      );
      return toFloodReportView({ ...row!, distance_m: 0 }, user.id);
    });
  }

  async vote(user: AuthUser, reportId: number, dto: VoteFloodReportDto) {
    return inTransaction(this.dataSource, async (tx) => {
      await this.assertInGoodStanding(tx, user.id);
      // FOR SHARE: the report cannot be removed while the vote goes in.
      const report = await tx.one<FloodReportRow>(
        `SELECT ${REPORT_WITH_VOTES_SQL} FROM flood_reports fr WHERE fr.id = $1 FOR SHARE OF fr`,
        [reportId],
      );
      if (!report) {
        throw new NotFoundException(`Flood report ${reportId} not found`);
      }
      const distance = this.assertCanVote(report, user.id, dto);
      await tx.rows(
        `INSERT INTO flood_votes (report_id, voter_id, vote, voter_lat, voter_lng, distance_m)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [reportId, user.id, dto.vote, dto.lat, dto.lng, distance],
      );
      const counted = dto.vote === 'CONFIRM' ? { confirms: report.confirms + 1 } : { denies: report.denies + 1 };
      return toFloodReportView({ ...report, ...counted, my_vote: dto.vote, distance_m: distance }, user.id);
    });
  }

  /** Live reports near a point, nearest first, with the caller's own vote. */
  async nearby(user: AuthUser, query: NearbyFloodReportsQueryDto) {
    const radiusM = query.radius_km * 1000;
    const latDeg = radiusM / METERS_PER_DEG_LAT;
    const lngDeg = latDeg / Math.max(Math.cos((query.lat * Math.PI) / 180), 0.01);
    const rows: FloodReportRow[] = await this.dataSource.query(NEARBY_SQL, [
      query.lat,
      query.lng,
      user.id,
      radiusM,
      latDeg,
      lngDeg,
    ]);
    return rows.map((row) => toFloodReportView(row, user.id));
  }

  /** Staff list, newest first. active=true: live now; false: expired or removed. */
  async list(query: FloodReportsQueryDto): Promise<Page<ReturnType<typeof toStaffFloodReportView>>> {
    const { page, limit } = query;
    const where = `($1::boolean IS NULL OR $1 = (${LIVE_SQL}))`;
    const rows: FloodReportRow[] = await this.dataSource.query(
      `SELECT ${REPORT_WITH_VOTES_SQL} FROM flood_reports fr WHERE ${where} ORDER BY fr.id DESC LIMIT $2 OFFSET $3`,
      [query.active ?? null, limit, (page - 1) * limit],
    );
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM flood_reports fr WHERE ${where}`,
      [query.active ?? null],
    );
    return { data: rows.map((row) => toStaffFloodReportView(row)), meta: { page, limit, total } };
  }

  /** FR-FL-3: an Admin takes a false report down at once; the row stays for the record. */
  async remove(actor: AuthUser, reportId: number, dto: RemoveFloodReportDto) {
    return inTransaction(this.dataSource, async (tx) => {
      const report = await tx.one<FloodReportRow>(
        `SELECT ${REPORT_WITH_VOTES_SQL} FROM flood_reports fr WHERE fr.id = $1 FOR UPDATE OF fr`,
        [reportId],
      );
      if (!report) {
        throw new NotFoundException(`Flood report ${reportId} not found`);
      }
      if (report.removed_at) {
        throw new ConflictException('This flood report was already removed');
      }
      const removed = await tx.one<Pick<FloodReportRow, 'removed_at' | 'removed_by' | 'removal_reason'>>(
        `UPDATE flood_reports SET removed_at = now(), removed_by = $2, removal_reason = $3
          WHERE id = $1 RETURNING removed_at, removed_by, removal_reason`,
        [reportId, actor.id, dto.reason],
      );
      return toStaffFloodReportView({ ...report, ...removed! });
    });
  }

  /** Reports live at `at` that reached confirmation: what ReportedFloodHazardSource turns into hazards. */
  async confirmedAt(at: Date = new Date()): Promise<FloodReportRow[]> {
    const rows: FloodReportRow[] = await this.dataSource.query(
      `SELECT ${REPORT_WITH_VOTES_SQL} FROM flood_reports fr
        WHERE (fr.removed_at IS NULL OR fr.removed_at > $1) AND fr.created_at <= $1 AND fr.expires_at > $1
        ORDER BY fr.id`,
      [at],
    );
    return rows.filter(isConfirmed);
  }

  /** README §15: a driver with no active strikes and 100 or more trips. */
  private async isTrusted(tx: Tx, driverId: number): Promise<boolean> {
    const row = await tx.one<{ trusted: boolean }>(TRUSTED_SQL, [driverId, TRUSTED_MIN_TRIPS]);
    return row?.trusted === true;
  }

  private async assertInGoodStanding(tx: Tx, userId: number): Promise<void> {
    const me = await tx.one<{ suspended_until: Date | null }>(
      'SELECT suspended_until FROM users WHERE id = $1 FOR SHARE',
      [userId],
    );
    assertNotSuspended({ suspendedUntil: me?.suspended_until });
  }

  /** Refuses a vote on a closed report, on one's own, or from too far away. Returns the distance. */
  private assertCanVote(report: FloodReportRow, voterId: number, dto: VoteFloodReportDto): number {
    if (report.removed_at) {
      throw new ConflictException('This flood report was removed');
    }
    if (!isLive(report)) {
      throw new ConflictException('This flood report has expired');
    }
    if (votingClosesAt(report).getTime() <= Date.now()) {
      throw new ConflictException(
        `Votes are taken in a report's first ${VOTE_WINDOW_MINUTES} minutes: report the water again if it is still there`,
      );
    }
    if (report.reporter_id === voterId) {
      throw new ConflictException('You made this report: it already counts as your confirmation');
    }
    const distance = Math.round(straightLineMeters({ lat: dto.lat, lng: dto.lng }, { lat: Number(report.lat), lng: Number(report.lng) }));
    if (distance > VOTE_RADIUS_M) {
      throw new ForbiddenException(`Only people within ${VOTE_RADIUS_M} m of the water can vote: you are ${distance} m away`);
    }
    return distance;
  }
}
