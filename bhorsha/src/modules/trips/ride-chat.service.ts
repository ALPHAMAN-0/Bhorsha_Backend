import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { isStaff, type AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { maskContacts } from './chat-text.js';
import { ACTIVE_RIDE_STATUSES, LIVE_SEAT_STATUSES } from './trip-views.js';

/** The most messages one read returns: a ride's chat is short. */
const PAGE = 100;

interface ThreadRow {
  ride_id: number;
  ride_status: string;
  driver_id: number | null;
  rider_id: number;
  seat_status: string;
}

/** The rider's latest seat on the ride: their thread with its driver. */
const THREAD_SQL = `
SELECT r.id AS ride_id, r.status AS ride_status, r.driver_id, p.rider_id, p.status AS seat_status
  FROM rides r
  JOIN ride_passengers p ON p.ride_id = r.id AND p.rider_id = $2
 WHERE r.id = $1
 ORDER BY p.id DESC
 LIMIT 1`;

const RIDE_SQL = `SELECT id, driver_id FROM rides WHERE id = $1`;

const MESSAGE_COLUMNS = `
m.id, m.ride_id, m.rider_id, m.sender_id, m.body, m.masked, m.created_at,
split_part(u.full_name, ' ', 1) AS sender_first_name`;

const INSERT_SQL = `
WITH m AS (
  INSERT INTO ride_messages (ride_id, rider_id, sender_id, body, masked)
  VALUES ($1, $2, $3, $4, $5)
  RETURNING *
)
SELECT ${MESSAGE_COLUMNS} FROM m JOIN users u ON u.id = m.sender_id`;

const THREAD_MESSAGES_SQL = `
SELECT ${MESSAGE_COLUMNS}
  FROM ride_messages m
  JOIN users u ON u.id = m.sender_id
 WHERE m.ride_id = $1 AND m.rider_id = $2 AND m.id > $3
 ORDER BY m.id
 LIMIT $4`;

interface MessageRow {
  id: number;
  ride_id: number;
  rider_id: number;
  sender_id: number;
  body: string;
  masked: boolean;
  created_at: Date;
  sender_first_name: string;
}

/** A chat message as both sides see it: first names only, never a phone number (ADR-012). */
export interface MessageView {
  id: number;
  ride_id: number;
  rider_id: number;
  from: 'RIDER' | 'DRIVER';
  sender_first_name: string;
  text: string;
  /** True when a phone number or email was hidden from it. */
  masked: boolean;
  sent_at: Date;
}

export const toMessageView = (row: MessageRow): MessageView => ({
  id: Number(row.id),
  ride_id: Number(row.ride_id),
  rider_id: Number(row.rider_id),
  from: Number(row.sender_id) === Number(row.rider_id) ? 'RIDER' : 'DRIVER',
  sender_first_name: row.sender_first_name,
  text: row.body,
  masked: row.masked,
  sent_at: row.created_at,
});

/**
 * In-app chat with masked contact (R14, FR-TR-4). One thread per seat: the rider and whoever
 * drives the ride now. Both write while the ride is under way and the seat is live; afterwards the
 * thread is read-only. Support and Admin read threads for complaints and never write.
 */
@Injectable()
export class RideChatService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly realtime: RealtimeService,
  ) {}

  async send(user: AuthUser, rideId: number, text: string, riderId?: number): Promise<MessageView> {
    const thread = await this.threadFor(user, rideId, riderId);
    if (!ACTIVE_RIDE_STATUSES.includes(thread.ride_status) || !LIVE_SEAT_STATUSES.includes(thread.seat_status)) {
      throw new ConflictException('This chat is closed: the ride is over for this rider');
    }
    const { text: body, masked } = maskContacts(text);
    const [row]: MessageRow[] = await this.dataSource.query(INSERT_SQL, [rideId, thread.rider_id, user.id, body, masked]);
    const view = toMessageView(row);
    this.realtime.chatMessage(Number(thread.rider_id), thread.driver_id === null ? null : Number(thread.driver_id), {
      ...view,
    });
    return view;
  }

  async list(user: AuthUser, rideId: number, riderId?: number, afterId = 0): Promise<MessageView[]> {
    const thread = await this.threadFor(user, rideId, riderId);
    const rows: MessageRow[] = await this.dataSource.query(THREAD_MESSAGES_SQL, [rideId, thread.rider_id, afterId, PAGE]);
    return rows.map(toMessageView);
  }

  /**
   * The thread the user may use: a rider's own; for the ride's driver or staff, the named rider's.
   * Staff can only read (send() is not open to them by its route).
   */
  private async threadFor(user: AuthUser, rideId: number, riderId?: number): Promise<ThreadRow> {
    if (user.role === Role.RIDER) {
      if (riderId !== undefined && riderId !== user.id) {
        throw new ForbiddenException('A rider can only use their own chat');
      }
      return this.thread(rideId, user.id, 'You have no seat on this ride');
    }
    const [ride]: Array<{ id: number; driver_id: number | null }> = await this.dataSource.query(RIDE_SQL, [rideId]);
    if (!ride) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    if (!isStaff(user) && Number(ride.driver_id) !== user.id) {
      throw new ForbiddenException('Only the driver of this ride can use its chat');
    }
    if (riderId === undefined) {
      throw new BadRequestException('rider_id is required: say which rider of the ride');
    }
    return this.thread(rideId, riderId, `Rider ${riderId} has no seat on this ride`);
  }

  private async thread(rideId: number, riderId: number, missing: string): Promise<ThreadRow> {
    const [row]: ThreadRow[] = await this.dataSource.query(THREAD_SQL, [rideId, riderId]);
    if (!row) {
      throw new NotFoundException(missing);
    }
    return row;
  }
}
