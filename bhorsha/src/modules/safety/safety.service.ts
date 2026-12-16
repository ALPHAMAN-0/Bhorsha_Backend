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

export interface TrackingView {
  status: 'LIVE';
  person_first_name: string;
  sos_at: Date;
  expires_at: Date;
  /** The driver's live position while the ride is under way, otherwise where the SOS was sent. */
  position: { lat: number; lng: number; at: Date; source: 'DRIVER_LIVE' | 'SOS' } | null;
  ride: { id: number; status: string; vehicle_type: string; vehicle_reg_no: string | null; driver_first_name: string | null } | null;
  emergency: typeof EMERGENCY_CALL;
}

interface Sender {
  first_name: string;
  contact_phone: string | null;
}

const SENDER_SQL = `
SELECT split_part(full_name, ' ', 1) AS first_name, emergency_contact_phone AS contact_phone
  FROM users WHERE id = $1`;

const INSERT_SQL = `
INSERT INTO sos_events (user_id, ride_id, lat, lng, tracking_token_hash, tracking_expires_at)
VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))
RETURNING id, tracking_expires_at`;

const OUTCOME_SQL = `
UPDATE sos_events SET email_status = $2, sms_status = $3, sms_to_masked = $4 WHERE id = $1`;

const TRACK_SQL = `
SELECT s.ride_id, s.lat::float8 AS lat, s.lng::float8 AS lng, s.created_at, s.tracking_expires_at,
       s.tracking_expires_at <= now() AS expired,
       split_part(u.full_name, ' ', 1) AS person_first_name,
       r.status AS ride_status, r.vehicle_type, r.driver_id, v.reg_no AS vehicle_reg_no,
       split_part(d.full_name, ' ', 1) AS driver_first_name
  FROM sos_events s
  JOIN users u ON u.id = s.user_id
  LEFT JOIN rides r ON r.id = s.ride_id
  LEFT JOIN vehicles v ON v.id = r.vehicle_id
  LEFT JOIN users d ON d.id = r.driver_id
 WHERE s.tracking_token_hash = $1`;

interface TrackRow {
  ride_id: number | null;
  lat: number | null;
  lng: number | null;
  created_at: Date;
  tracking_expires_at: Date;
  expired: boolean;
  person_first_name: string;
  ride_status: string | null;
  vehicle_type: string | null;
  driver_id: number | null;
  vehicle_reg_no: string | null;
  driver_first_name: string | null;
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
    const publicApiUrl = config.get<string>('PUBLIC_API_URL');
    if (!publicApiUrl && config.get<string>('NODE_ENV') === 'production') {
      this.logger.warn('PUBLIC_API_URL is not set: SOS tracking links will point to localhost');
    }
    this.publicApiUrl = publicApiUrl || `http://localhost:${config.get<string>('PORT') || 3000}`;
  }

  async triggerSos(userId: number, ride: SosRide | null, lat?: number, lng?: number): Promise<SosAlert> {
    const sentAt = new Date();
    const point = lat !== undefined && lng !== undefined ? { lat, lng } : null;
    const rideId = ride?.id ?? null;
    const token = newTrackingToken();
    const [sender]: Sender[] = await this.dataSource.query(SENDER_SQL, [userId]);
    const [event]: Array<{ id: number; tracking_expires_at: Date }> = await this.dataSource.query(INSERT_SQL, [
      userId, rideId, point?.lat ?? null, point?.lng ?? null, tokenHash(token), TRACKING_HOURS,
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

  /** The public live-tracking page of an SOS, for whoever holds the link (R15). */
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
      position: await this.positionOf(row),
      ride:
        row.ride_id === null
          ? null
          : {
              id: Number(row.ride_id),
              status: row.ride_status ?? 'UNKNOWN',
              vehicle_type: row.vehicle_type ?? 'UNKNOWN',
              vehicle_reg_no: row.vehicle_reg_no,
              driver_first_name: row.driver_first_name,
            },
      emergency: EMERGENCY_CALL,
    };
  }

  private async positionOf(row: TrackRow): Promise<TrackingView['position']> {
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
          <h2 style="color: #d9534f; margin-top: 0;">🚨 BHORSHA EMERGENCY DISPATCH ALERT</h2>
          <p>An emergency SOS distress signal was triggered from the passenger application:</p>
          <table style="width: 100%; border-collapse: collapse; margin-top: 10px;">
            <tr><td style="padding: 6px; font-weight: bold; width: 140px;">User ID:</td><td style="padding: 6px;">#${userId}</td></tr>
            <tr><td style="padding: 6px; font-weight: bold;">Ride ID:</td><td style="padding: 6px;">${rideLabel}</td></tr>${rideRows}
            <tr><td style="padding: 6px; font-weight: bold;">Coordinates:</td><td style="padding: 6px;">${point?.lat ?? 'N/A'}, ${point?.lng ?? 'N/A'}</td></tr>
            <tr><td style="padding: 6px; font-weight: bold;">Live tracking:</td><td style="padding: 6px;"><a href="${url}">${url}</a></td></tr>
            <tr><td style="padding: 6px; font-weight: bold;">Timestamp (Dhaka):</td><td style="padding: 6px;">${dhakaTime}</td></tr>
          </table>
          <div style="margin-top: 15px; padding: 10px; background-color: #f9f2f4; border-left: 4px solid #d9534f;">
            <strong>Immediate Protocol:</strong> Emergency control center notified. 999 Police dispatch bridge alerted.
          </div>
        </div>
      `,
    });
  }
}
