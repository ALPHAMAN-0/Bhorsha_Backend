import { GoneException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { NotifyService } from '../notify/notify.service.js';
import { maskPhone, type SmsProvider } from '../notify/sms.provider.js';
import type { LocationService } from '../realtime/location.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import { SafetyService } from './safety.service.js';
import { newTrackingToken } from './sos-tracking.js';

interface Fake {
  contactPhone?: string | null;
  emailed?: boolean;
  smsFails?: boolean;
  smsLogOnly?: boolean;
  track?: Record<string, unknown> | null;
  list?: Record<string, unknown>[];
  live?: { lat: number; lng: number; at: number } | null;
}

function setup(fake: Fake = {}) {
  const outcome: unknown[][] = [];
  const saved: unknown[][] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const text = sql.trim();
    if (text.startsWith('SELECT split_part(full_name')) {
      return [{ first_name: 'Nusrat', contact_phone: fake.contactPhone === undefined ? '01712345678' : fake.contactPhone }];
    }
    if (text.startsWith('INSERT INTO sos_events')) saved.push(params);
    if (text.startsWith('INSERT INTO sos_events')) return [{ id: 77, tracking_expires_at: new Date('2026-12-16T12:00:00Z') }];
    if (text.startsWith('UPDATE sos_events')) {
      outcome.push(params);
      return [];
    }
    if (text.startsWith('SELECT s.ride_id')) return fake.track ? [fake.track] : [];
    if (text.startsWith('SELECT s.id')) return fake.list ?? [];
    if (text.startsWith('SELECT count(*)')) return [{ total: fake.list?.length ?? 0 }];
    throw new Error(`unexpected SQL: ${text.slice(0, 50)}`);
  });
  const sendEmail = vi.fn(async (_mail: { html: string }) => fake.emailed ?? true);
  const notify = { sendEmail } as unknown as NotifyService;
  const send = vi.fn(async () => {
    if (fake.smsFails) throw new Error('gateway down');
  });
  const sms: SmsProvider = { name: 'fake', logOnly: fake.smsLogOnly, send };
  const sosAlert = vi.fn();
  const realtime = { sosAlert } as unknown as RealtimeService;
  const locations = { stateOf: vi.fn(async () => fake.live ?? null) } as unknown as LocationService;
  const config = { get: (key: string) => (key === 'PUBLIC_API_URL' ? 'https://api.bhorsha.test' : undefined) } as unknown as ConfigService;
  const service = new SafetyService(notify, { query } as unknown as DataSource, sms, realtime, locations, config);
  return { service, outcome, saved, send, sosAlert, sendEmail };
}

const ride = { id: 42, status: 'IN_PROGRESS', driver_id: 4, vehicle_id: 9 };
const MASKED = maskPhone('01712345678');

describe('SafetyService.triggerSos (R15)', () => {
  it('alerts ops, emails the inbox and texts the contact a tracking link', async () => {
    const { service, outcome, send, sosAlert } = setup();
    const alert = await service.triggerSos(30, ride, 23.81, 90.41);
    expect(alert).toMatchObject({
      status: 'SENT', id: 77, ride_id: 42, sms: { status: 'SENT', to: MASKED }, emergency: { number: '999', call: 'tel:999' },
    });
    expect(alert.tracking_url).toMatch(/^https:\/\/api\.bhorsha\.test\/api\/v1\/track\/[A-Za-z0-9_-]{43}$/);
    expect(send).toHaveBeenCalledWith('01712345678', expect.stringContaining(alert.tracking_url));
    expect(sosAlert).toHaveBeenCalledWith(expect.objectContaining({ id: 77, userId: 30, rideId: 42, lat: 23.81 }));
    expect(outcome[0]).toEqual([77, 'SENT', 'SENT', MASKED]);
  });

  it('keeps who drove and in what: the ride may lose that driver later', async () => {
    const { service, saved } = setup();
    await service.triggerSos(30, ride);
    expect(saved[0]).toEqual([30, 42, null, null, expect.any(String), 4, 9, expect.any(Number)]);
  });

  it('still sends when the user saved no emergency contact', async () => {
    const { service, outcome, send } = setup({ contactPhone: null });
    await expect(service.triggerSos(30, null)).resolves.toMatchObject({ sms: { status: 'NO_CONTACT', to: null } });
    expect(send).not.toHaveBeenCalled();
    expect(outcome[0]).toEqual([77, 'SENT', 'NO_CONTACT', null]);
  });

  it('counts as sent when only the SMS got through', async () => {
    const { service } = setup({ emailed: false });
    await expect(service.triggerSos(30, ride)).resolves.toMatchObject({ sms: { status: 'SENT' } });
  });

  it('answers 503, with 999, when neither the email nor the SMS got through', async () => {
    const { service, outcome } = setup({ emailed: false, smsFails: true });
    const failed = service.triggerSos(30, ride);
    await expect(failed).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(failed).rejects.toThrow('Call 999');
    expect(outcome[0]).toEqual([77, 'FAILED', 'FAILED', MASKED]);
  });

  it('does not call a text sent that only reached the log', async () => {
    const { service, outcome, send } = setup({ smsLogOnly: true });
    await expect(service.triggerSos(30, ride)).resolves.toMatchObject({ sms: { status: 'FAILED', to: MASKED } });
    expect(send).not.toHaveBeenCalled(); // the link stays out of the log too
    expect(outcome[0]).toEqual([77, 'SENT', 'FAILED', MASKED]);
    await expect(setup({ smsLogOnly: true, emailed: false }).service.triggerSos(30, ride)).rejects.toThrow('Call 999');
  });

  it('tells the safety inbox what to do, and that nobody has called 999', async () => {
    const { service, sendEmail } = setup();
    await service.triggerSos(30, ride);
    const { html } = sendEmail.mock.calls[0][0];
    expect(html).toContain('Nobody has called 999');
    expect(html).not.toMatch(/dispatch|notified|alerted/i);
  });
});

describe('SafetyService.track (R15)', () => {
  const row = {
    ride_id: 42, lat: 23.81, lng: 90.41, created_at: new Date(), tracking_expires_at: new Date(), expired: false,
    person_first_name: 'Nusrat', person: 'ON_BOARD', ride_status: 'IN_PROGRESS', vehicle_type: 'CAR', driver_id: 4,
    vehicle_reg_no: 'DHAKA-METRO-GA-11-1111', driver_first_name: 'Karim',
  };

  it("shows the driver's live position while the ride is under way", async () => {
    const { service } = setup({ track: row, live: { lat: 23.9, lng: 90.5, at: Date.now() } });
    await expect(service.track(newTrackingToken())).resolves.toMatchObject({
      status: 'LIVE', person_first_name: 'Nusrat', position: { lat: 23.9, source: 'DRIVER_LIVE' },
      sos_position: { lat: 23.81, lng: 90.41 },
      ride: { id: 42, person: 'ON_BOARD', vehicle_reg_no: 'DHAKA-METRO-GA-11-1111', driver_first_name: 'Karim' },
    });
  });

  it('stops following the driver once the person has left, though a shared ride goes on', async () => {
    const { service } = setup({ track: { ...row, person: 'LEFT' }, live: { lat: 23.9, lng: 90.5, at: Date.now() } });
    await expect(service.track(newTrackingToken())).resolves.toMatchObject({
      position: { lat: 23.81, source: 'SOS' }, ride: { status: 'IN_PROGRESS', person: 'LEFT' },
    });
  });

  it('has no position when the phone gave none and there is no ride', async () => {
    const general = { ...row, ride_id: null, ride_status: null, vehicle_type: null, driver_id: null, person: 'LEFT', lat: null, lng: null };
    await expect(setup({ track: general }).service.track(newTrackingToken())).resolves.toMatchObject({
      position: null, sos_position: null, ride: null,
    });
  });

  it('falls back to where the SOS was sent once the ride is over', async () => {
    const { service } = setup({ track: { ...row, ride_status: 'COMPLETED' }, live: { lat: 1, lng: 1, at: 0 } });
    await expect(service.track(newTrackingToken())).resolves.toMatchObject({ position: { lat: 23.81, source: 'SOS' } });
  });

  it('refuses a malformed token without asking the database, an unknown one and an expired one', async () => {
    await expect(setup().service.track('nope')).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup({ track: null }).service.track(newTrackingToken())).rejects.toBeInstanceOf(NotFoundException);
    await expect(setup({ track: { ...row, expired: true } }).service.track(newTrackingToken())).rejects.toBeInstanceOf(GoneException);
  });
});

describe('SafetyService.list', () => {
  const alert = {
    id: 77, ride_id: 42, lat: 23.81, lng: 90.41, created_at: new Date('2026-12-16T10:00:00Z'),
    email_status: 'SENT', sms_status: 'SENT', sms_to_masked: MASKED,
    person_id: 30, person_name: 'Nusrat Jahan', person_role: 'RIDER', person_phone: '+8801711000003',
    ride_status: 'IN_PROGRESS', vehicle_type: 'CAR', driver_id: 4,
    sos_driver_id: 4, vehicle_reg_no: 'DHAKA METRO-GA 11-2345', driver_name: 'Karim Uddin',
  };

  it('says who needs help, how to reach them and where the driver is now', async () => {
    const { service } = setup({ list: [alert], live: { lat: 23.9, lng: 90.5, at: 1_765_000_000_000 } });

    expect(await service.list(1, 10)).toEqual({
      data: [
        {
          id: 77,
          sent_at: alert.created_at,
          person: { id: 30, full_name: 'Nusrat Jahan', role: 'RIDER', phone: '+8801711000003' },
          ride: { id: 42, status: 'IN_PROGRESS', vehicle_type: 'CAR', vehicle_reg_no: 'DHAKA METRO-GA 11-2345', driver_id: 4, driver_name: 'Karim Uddin' },
          position: { lat: 23.9, lng: 90.5, at: new Date(1_765_000_000_000), source: 'DRIVER_LIVE' },
          email_status: 'SENT',
          sms_status: 'SENT',
          sms_to: MASKED,
        },
      ],
      meta: { page: 1, limit: 10, total: 1 },
    });
  });

  it('still names the driver who has left the ride since', async () => {
    const { service } = setup({ list: [{ ...alert, ride_status: 'REQUESTED', driver_id: null }], live: { lat: 23.9, lng: 90.5, at: 1 } });

    expect((await service.list(1, 10)).data[0]).toMatchObject({
      ride: { status: 'REQUESTED', driver_id: 4, driver_name: 'Karim Uddin', vehicle_reg_no: 'DHAKA METRO-GA 11-2345' },
      position: { lat: 23.81, lng: 90.41, source: 'SOS' },
    });
  });

  it('keeps an alert without a ride and without a place', async () => {
    const general = { ...alert, ride_id: null, ride_status: null, vehicle_type: null, driver_id: null, sos_driver_id: null, vehicle_reg_no: null, driver_name: null, lat: null, lng: null };
    const { service } = setup({ list: [general], live: { lat: 23.9, lng: 90.5, at: 1 } });

    expect((await service.list(1, 10)).data[0]).toMatchObject({ ride: null, position: null });
  });
});
