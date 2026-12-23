import {
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { Page } from '../../common/dto/page.js';
import { NotifyService } from '../notify/notify.service.js';
import { maskPhone, SMS_PROVIDER, type SmsProvider } from '../notify/sms.provider.js';
import { LocationService } from '../realtime/location.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { ACTIVE_RIDE_STATUSES } from '../trips/trip-views.js';
import {
  EMERGENCY_CALL,
  looksLikeToken,
  newTrackingToken,
  sosSmsText,
  tokenHash,
  TRACKING_HOURS,
  trackingUrl,
} from './sos-tracking.js';

const SAFETY_INBOX = 'safety-operations@bhorsha.com';

/** The ride an SOS is about. The caller has already checked the sender is on it. */
export interface SosRide {
  id: number;
  status: string;
  driver_id: number | null;
  vehicle_id: number | null;
}

export type SmsStatus = 'SENT' | 'FAILED' | 'NO_CONTACT';

export interface SosAlert {
  status: 'SENT';
  /** The sos_events row. */
  id: number;
  user_id: number;
  ride_id: number | null;
  lat: number | null;
  lng: number | null;
  sent_to: string;
  sent_at: string;
  /** The SMS to the sender's emergency contact (R15): to whom (masked) and how it went. */
  sms: { status: SmsStatus; to: string | null };
  /** The live-tracking page the emergency contact got; the sender may share it too. */
  tracking_url: string;
  tracking_expires_at: string;
  /** The 999 shortcut: the app shows it as a call button. */
  emergency: typeof EMERGENCY_CALL;
}

/** The person who sent the SOS, in their ride now: its driver, waiting for the pickup, picked up, or off it. */
export type PersonInRide = 'DRIVING' | 'WAITING' | 'ON_BOARD' | 'LEFT';

export interface TrackingView {
  status: 'LIVE';
  person_first_name: string;
  sos_at: Date;
  expires_at: Date;
  /** The driver's live position while the person is on the ride, otherwise where the SOS was sent. */
  position: { lat: number; lng: number; at: Date; source: 'DRIVER_LIVE' | 'SOS' } | null;
  /** Where the SOS was sent; null when the phone gave no location. */
  sos_position: { lat: number; lng: number } | null;
  ride: {
    id: number;
    status: string;
    person: PersonInRide;
    vehicle_type: string;
    /** The vehicle and the driver of now; after a driver's cancel, those the ride had at the SOS. */
    vehicle_reg_no: string | null;
    driver_first_name: string | null;
  } | null;
  emergency: typeof EMERGENCY_CALL;
}

/** One SOS in the staff list: who needs help, how to reach them and where they are now. */
export interface SosListItem {
  id: number;
  sent_at: Date;
  person: { id: number; full_name: string; role: string; phone: string };
  ride: {
    id: number;
    /** Where the ride stands now. */
    status: string;
    vehicle_type: string;
    /** The vehicle and the driver when the SOS was sent, even if they left the ride since. */
    vehicle_reg_no: string | null;
    driver_id: number | null;
    driver_name: string | null;
  } | null;
  position: TrackingView['position'];
  email_status: string;
  sms_status: string;
  /** The emergency contact's phone, masked. */
  sms_to: string | null;
}

interface Sender {
  first_name: string;
  contact_phone: string | null;
}

const SENDER_SQL = `
SELECT split_part(full_name, ' ', 1) AS first_name, emergency_contact_phone AS contact_phone
  FROM users WHERE id = $1`;

const INSERT_SQL = `
INSERT INTO sos_events (user_id, ride_id, lat, lng, tracking_token_hash, driver_id, vehicle_id, tracking_expires_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(hours => $8))
RETURNING id, tracking_expires_at`;

const OUTCOME_SQL = `
UPDATE sos_events SET email_status = $2, sms_status = $3, sms_to_masked = $4 WHERE id = $1`;

const TRACK_SQL = `
SELECT s.ride_id, s.lat::float8 AS lat, s.lng::float8 AS lng, s.created_at, s.tracking_expires_at,
       s.tracking_expires_at <= now() AS expired,
       split_part(u.full_name, ' ', 1) AS person_first_name,
       r.status AS ride_status, r.vehicle_type, r.driver_id, v.reg_no AS vehicle_reg_no,
       split_part(d.full_name, ' ', 1) AS driver_first_name,
       CASE WHEN r.status IN ('COMPLETED', 'CANCELLED') THEN 'LEFT'
            WHEN r.driver_id = s.user_id THEN 'DRIVING'
            WHEN seat.status = 'PICKED_UP' THEN 'ON_BOARD'
            WHEN seat.status = 'CONFIRMED' THEN 'WAITING'
            ELSE 'LEFT' END AS person
  FROM sos_events s
  JOIN users u ON u.id = s.user_id
  LEFT JOIN rides r ON r.id = s.ride_id
  LEFT JOIN vehicles v ON v.id = COALESCE(r.vehicle_id, s.vehicle_id)
  LEFT JOIN users d ON d.id = COALESCE(r.driver_id, s.driver_id)
  LEFT JOIN LATERAL (SELECT status FROM ride_passengers
                      WHERE ride_id = s.ride_id AND rider_id = s.user_id ORDER BY id DESC LIMIT 1) seat ON true
 WHERE s.tracking_token_hash = $1`;

const LIST_SQL = `
SELECT s.id, s.ride_id, s.lat::float8 AS lat, s.lng::float8 AS lng, s.created_at,
       s.email_status, s.sms_status, s.sms_to_masked,
       u.id AS person_id, u.full_name AS person_name, u.role AS person_role, u.phone AS person_phone,
       r.status AS ride_status, r.vehicle_type, r.driver_id,
       s.driver_id AS sos_driver_id, v.reg_no AS vehicle_reg_no, d.full_name AS driver_name
  FROM sos_events s
  JOIN users u ON u.id = s.user_id
  LEFT JOIN rides r ON r.id = s.ride_id
  LEFT JOIN vehicles v ON v.id = s.vehicle_id
  LEFT JOIN users d ON d.id = s.driver_id
 ORDER BY s.id DESC
 LIMIT $1 OFFSET $2`;

/** What a position is worked out from: where the SOS was sent, and the ride it is about. */
interface PlaceRow {
  ride_id: number | null;
  lat: number | null;
  lng: number | null;
  created_at: Date;
  ride_status: string | null;
  /** Who drives the ride now: their position is the live one. */
  driver_id: number | null;
}

interface TrackRow extends PlaceRow {
  tracking_expires_at: Date;
  expired: boolean;
  person_first_name: string;
  person: PersonInRide;
  vehicle_type: string | null;
  vehicle_reg_no: string | null;
  driver_first_name: string | null;
}

interface ListRow extends PlaceRow {
  id: number;
  email_status: string;
  sms_status: string;
  sms_to_masked: string | null;
  person_id: number;
  person_name: string;
  person_role: string;
  person_phone: string;
  vehicle_type: string | null;
  /** The driver and the vehicle when the SOS was sent. */
  sos_driver_id: number | null;
  vehicle_reg_no: string | null;
  driver_name: string | null;
}

/**
 * SOS alerts (FR-18, FR-TR-5). Each SOS is recorded (sos_events), shown to ops at once
 * (`sos:alert`), emailed to the safety inbox and sent by SMS to the sender's emergency contact with a
 * live-tracking link (R15). The answer carries the 999 shortcut. If neither the email nor the SMS
 * got through, the caller gets a 503 instead of a false "sent".
 */
@Injectable()
export class SafetyService {
  private readonly logger = new Logger(SafetyService.name);
  private readonly publicApiUrl: string;

  constructor(
    private readonly notifyService: NotifyService,
    private readonly dataSource: DataSource,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    private readonly realtime: RealtimeService,
    private readonly locations: LocationService,
    config: ConfigService,
  ) {
    // Production does not start without it (config/env.validation.ts).
    this.publicApiUrl = config.get<string>('PUBLIC_API_URL') || `http://localhost:${config.get<string>('PORT') || 3000}`;
  }

  async triggerSos(userId: number, ride: SosRide | null, lat?: number, lng?: number): Promise<SosAlert> {
    const sentAt = new Date();
    const point = lat !== undefined && lng !== undefined ? { lat, lng } : null;
    const rideId = ride?.id ?? null;
    const token = newTrackingToken();
    const [sender]: Sender[] = await this.dataSource.query(SENDER_SQL, [userId]);
    const [event]: Array<{ id: number; tracking_expires_at: Date }> = await this.dataSource.query(INSERT_SQL, [
      userId, rideId, point?.lat ?? null, point?.lng ?? null, tokenHash(token),
      ride?.driver_id ?? null, ride?.vehicle_id ?? null, TRACKING_HOURS,
    ]);
    const url = trackingUrl(this.publicApiUrl, token);
    this.logger.warn(`🚨 [SOS ${event.id}] User #${userId} on Ride ${rideId ?? 'N/A'} at [${lat ?? 'N/A'}, ${lng ?? 'N/A'}]`);
    this.realtime.sosAlert({ id: event.id, userId, rideId, lat: point?.lat ?? null, lng: point?.lng ?? null, at: sentAt.toISOString() });

    const [emailed, sms] = await Promise.all([
      this.emailSafetyInbox(userId, ride, point, sentAt, url),
      this.smsContact(sender, rideId, url),
    ]);
    await this.dataSource.query(OUTCOME_SQL, [event.id, emailed ? 'SENT' : 'FAILED', sms.status, sms.to]);
    if (!emailed && sms.status !== 'SENT') {
      this.logger.error(`SOS ${event.id} from user #${userId} could not be emailed or texted`);
      throw new ServiceUnavailableException('The SOS alert could not be sent. Call 999 now.');
    }
    return {
      status: 'SENT',
      id: Number(event.id),
      user_id: userId,
      ride_id: rideId,
      lat: point?.lat ?? null,
      lng: point?.lng ?? null,
      sent_to: SAFETY_INBOX,
      sent_at: sentAt.toISOString(),
      sms,
      tracking_url: url,
      tracking_expires_at: new Date(event.tracking_expires_at).toISOString(),
      emergency: EMERGENCY_CALL,
    };
  }

  /**
   * The SOS alerts for staff, newest first. `sos:alert` tells the consoles that are open; this is for
   * the officer who opens one later. It has the phone number, because the officer has to call.
   */
  async list(page: number, limit: number): Promise<Page<SosListItem>> {
    const rows: ListRow[] = await this.dataSource.query(LIST_SQL, [limit, (page - 1) * limit]);
    const [{ total }]: { total: number }[] = await this.dataSource.query('SELECT count(*)::int AS total FROM sos_events');
    const data = await Promise.all(
      rows.map(async (row): Promise<SosListItem> => ({
        id: Number(row.id),
        sent_at: row.created_at,
        person: { id: Number(row.person_id), full_name: row.person_name, role: row.person_role, phone: row.person_phone },
        ride:
          row.ride_id === null
            ? null
            : {
                id: Number(row.ride_id),
                status: row.ride_status ?? 'UNKNOWN',
                vehicle_type: row.vehicle_type ?? 'UNKNOWN',
                vehicle_reg_no: row.vehicle_reg_no,
                driver_id: row.sos_driver_id === null ? null : Number(row.sos_driver_id),
                driver_name: row.driver_name,
              },
        position: await this.positionOf(row),
        email_status: row.email_status,
        sms_status: row.sms_status,
        sms_to: row.sms_to_masked,
      })),
    );
    return { data, meta: { page, limit, total } };
  }

  /**
   * What the live-tracking link of an SOS shows whoever holds it (R15). Once the person has left the
   * ride, its driver and the other riders are not followed any more.
   */
  async track(token: string): Promise<TrackingView> {
    const [row]: TrackRow[] = looksLikeToken(token) ? await this.dataSource.query(TRACK_SQL, [tokenHash(token)]) : [];
    if (!row) {
      throw new NotFoundException('No such tracking link');
    }
    if (row.expired) {
      throw new GoneException('This tracking link has expired');
    }
    return {
      status: 'LIVE',
      person_first_name: row.person_first_name,
      sos_at: row.created_at,
      expires_at: row.tracking_expires_at,
      position: await this.positionOf(row.person === 'LEFT' ? { ...row, driver_id: null } : row),
      sos_position: row.lat === null || row.lng === null ? null : { lat: Number(row.lat), lng: Number(row.lng) },
      ride:
        row.ride_id === null
          ? null
          : {
              id: Number(row.ride_id),
              status: row.ride_status ?? 'UNKNOWN',
              person: row.person,
              vehicle_type: row.vehicle_type ?? 'UNKNOWN',
              vehicle_reg_no: row.vehicle_reg_no,
              driver_first_name: row.driver_first_name,
            },
      emergency: EMERGENCY_CALL,
    };
  }

  private async positionOf(row: PlaceRow): Promise<TrackingView['position']> {
    if (row.driver_id !== null && row.ride_status !== null && ACTIVE_RIDE_STATUSES.includes(row.ride_status)) {
      const live = await this.locations.stateOf(Number(row.driver_id));
      if (live) {
        return { lat: live.lat, lng: live.lng, at: new Date(live.at), source: 'DRIVER_LIVE' };
      }
    }
    return row.lat === null || row.lng === null
      ? null
      : { lat: Number(row.lat), lng: Number(row.lng), at: row.created_at, source: 'SOS' };
  }

  private async smsContact(sender: Sender | undefined, rideId: number | null, url: string): Promise<SosAlert['sms']> {
    const phone = sender?.contact_phone;
    if (!phone) {
      return { status: 'NO_CONTACT', to: null };
    }
    if (this.sms.logOnly) {
      this.logger.error(`SOS SMS to ${maskPhone(phone)} not sent: the ${this.sms.name} SMS provider only writes to the log`);
      return { status: 'FAILED', to: maskPhone(phone) };
    }
    try {
      await this.sms.send(phone, sosSmsText(sender.first_name, rideId, url));
      return { status: 'SENT', to: maskPhone(phone) };
    } catch (error) {
      this.logger.error(`SOS SMS to ${maskPhone(phone)} failed: ${(error as Error).message}`);
      return { status: 'FAILED', to: maskPhone(phone) };
    }
  }

  private async emailSafetyInbox(
    userId: number,
    ride: SosRide | null,
    point: { lat: number; lng: number } | null,
    sentAt: Date,
    url: string,
  ): Promise<boolean> {
    const dhakaTime = sentAt.toLocaleString('en-US', { timeZone: 'Asia/Dhaka' });
    const rideLabel = ride ? `#${ride.id}` : 'N/A';
    const rideRows = ride
      ? `
            <tr><td style="padding: 6px; font-weight: bold;">Ride status:</td><td style="padding: 6px;">${ride.status}</td></tr>
            <tr><td style="padding: 6px; font-weight: bold;">Driver ID:</td><td style="padding: 6px;">${ride.driver_id === null ? 'Not assigned' : `#${ride.driver_id}`}</td></tr>`
      : '';
    return this.notifyService.sendEmail({
      to: SAFETY_INBOX,
      subject: `🚨 [CRITICAL SOS] Emergency alert from User #${userId} (Ride ${rideLabel})`,
      priority: 'high',
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px; border: 3px solid #d9534f; border-radius: 8px;">
          <h2 style="color: #d9534f; margin-top: 0;">🚨 SOS from a Bhorsha user</h2>
          <p>User #${userId} pressed SOS in the app:</p>
          <table style="width: 100%; border-collapse: collapse; margin-top: 10px;">
            <tr><td style="padding: 6px; font-weight: bold; width: 140px;">User ID:</td><td style="padding: 6px;">#${userId}</td></tr>
            <tr><td style="padding: 6px; font-weight: bold;">Ride ID:</td><td style="padding: 6px;">${rideLabel}</td></tr>${rideRows}
            <tr><td style="padding: 6px; font-weight: bold;">Coordinates:</td><td style="padding: 6px;">${point?.lat ?? 'N/A'}, ${point?.lng ?? 'N/A'}</td></tr>
            <tr><td style="padding: 6px; font-weight: bold;">Live tracking:</td><td style="padding: 6px;"><a href="${url}">${url}</a></td></tr>
            <tr><td style="padding: 6px; font-weight: bold;">Timestamp (Dhaka):</td><td style="padding: 6px;">${dhakaTime}</td></tr>
          </table>
          <div style="margin-top: 15px; padding: 10px; background-color: #f9f2f4; border-left: 4px solid #d9534f;">
            <strong>What to do now:</strong> call the person. Their phone number is with this alert in the ops console, under SOS.
            Nobody has called 999: if they may be in danger, call 999 yourself.
          </div>
        </div>
      `,
    });
  }
}
