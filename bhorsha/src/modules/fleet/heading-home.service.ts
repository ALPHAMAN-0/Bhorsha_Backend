import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { inTransaction, type Tx } from '../../common/transaction.js';
import type { GeoPoint } from '../flood/geometry.js';
import type { StartHeadingHomeDto } from './dto/start-heading-home.dto.js';
import {
  HEADING_HOME_DAILY_USES,
  HEADING_HOME_MINUTES,
  HeadingHomeEnd,
  type HeadingHomeRow,
  toHeadingHomeView,
} from './heading-home.js';

const DHAKA_TODAY = `(now() AT TIME ZONE 'Asia/Dhaka')::date`;
const OPEN_SQL = `ended_at IS NULL AND expires_at > now()`;

/**
 * heading_home_sessions (R8, FR-DR-4): the driver names a place, and until the use ends dispatch
 * offers them only rides that take them towards it (see headsHome). 2 uses a day.
 */
@Injectable()
export class HeadingHomeService {
  constructor(private readonly dataSource: DataSource) {}

  async status(driverId: number) {
    const [active] = await this.dataSource.query(
      `SELECT * FROM heading_home_sessions WHERE driver_id = $1 AND ${OPEN_SQL}`,
      [driverId],
    );
    const [{ used }] = await this.dataSource.query(
      `SELECT count(*)::int AS used FROM heading_home_sessions WHERE driver_id = $1 AND service_day = ${DHAKA_TODAY}`,
      [driverId],
    );
    return this.view(active ?? null, used);
  }

  async start(driverId: number, dto: StartHeadingHomeDto) {
    return inTransaction(this.dataSource, async (tx) => {
      // The driver row is the lock: two taps at once can't both pass the daily count.
      const driver = await tx.one(`SELECT user_id FROM driver_profiles WHERE user_id = $1 FOR UPDATE`, [driverId]);
      if (!driver) {
        throw new NotFoundException('Driver profile not found');
      }
      await this.closeExpired(tx, driverId);
      const open = await tx.one(`SELECT id FROM heading_home_sessions WHERE driver_id = $1 AND ended_at IS NULL`, [driverId]);
      if (open) {
        throw new ConflictException('Heading home is already on: turn it off first to change the place');
      }
      const used = await this.usedToday(tx, driverId);
      if (used >= HEADING_HOME_DAILY_USES) {
        throw new ConflictException(`Heading home can be used ${HEADING_HOME_DAILY_USES} times a day: try again tomorrow`);
      }
      const row = await tx.one<HeadingHomeRow>(
        `INSERT INTO heading_home_sessions (driver_id, dest_lat, dest_lng, label, service_day, expires_at)
         VALUES ($1, $2, $3, $4, ${DHAKA_TODAY}, now() + make_interval(mins => $5))
         RETURNING *`,
        [driverId, dto.lat, dto.lng, dto.label ?? null, HEADING_HOME_MINUTES],
      );
      return this.view(row as HeadingHomeRow, used + 1);
    });
  }

  /** The driver turns it off. Turning off what is already off is not an error: nothing is open. */
  async stop(driverId: number) {
    await this.end(driverId, HeadingHomeEnd.TURNED_OFF);
    return this.status(driverId);
  }

  /** Called when the driver goes offline: an open use ends with them. */
  async end(driverId: number, reason: HeadingHomeEnd): Promise<void> {
    await this.dataSource.query(
      `UPDATE heading_home_sessions
          SET ended_at = LEAST(now(), expires_at),
              end_reason = CASE WHEN expires_at <= now() THEN 'EXPIRED' ELSE $2 END
        WHERE driver_id = $1 AND ended_at IS NULL`,
      [driverId, reason],
    );
  }

  /** Where the driver is heading, or null when the filter is off. Dispatch and the open-ride list use it. */
  async destinationOf(driverId: number): Promise<GeoPoint | null> {
    const [row] = await this.dataSource.query(
      `SELECT dest_lat, dest_lng FROM heading_home_sessions WHERE driver_id = $1 AND ${OPEN_SQL}`,
      [driverId],
    );
    return row ? { lat: Number(row.dest_lat), lng: Number(row.dest_lng) } : null;
  }

  private async closeExpired(tx: Tx, driverId: number): Promise<void> {
    await tx.rows(
      `UPDATE heading_home_sessions SET ended_at = expires_at, end_reason = 'EXPIRED'
        WHERE driver_id = $1 AND ended_at IS NULL AND expires_at <= now()`,
      [driverId],
    );
  }

  private async usedToday(tx: Tx, driverId: number): Promise<number> {
    const row = await tx.one<{ used: number }>(
      `SELECT count(*)::int AS used FROM heading_home_sessions WHERE driver_id = $1 AND service_day = ${DHAKA_TODAY}`,
      [driverId],
    );
    return row?.used ?? 0;
  }

  private view(active: HeadingHomeRow | null, used: number) {
    return {
      active: active ? toHeadingHomeView(active) : null,
      uses_today: used,
      uses_left: Math.max(0, HEADING_HOME_DAILY_USES - used),
    };
  }
}
