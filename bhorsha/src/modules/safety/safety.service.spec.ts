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
  track?: Record<string, unknown> | null;
  live?: { lat: number; lng: number; at: number } | null;
}

function setup(fake: Fake = {}) {
  const outcome: unknown[][] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const text = sql.trim();
    if (text.startsWith('SELECT split_part(full_name')) {
      return [{ first_name: 'Nusrat', contact_phone: fake.contactPhone === undefined ? '01712345678' : fake.contactPhone }];
    }
    if (text.startsWith('INSERT INTO sos_events')) return [{ id: 77, tracking_expires_at: new Date('2026-12-16T12:00:00Z') }];
    if (text.startsWith('UPDATE sos_events')) {
      outcome.push(params);
      return [];
    }
    if (text.startsWith('SELECT s.ride_id')) return fake.track ? [fake.track] : [];
    throw new Error(`unexpected SQL: ${text.slice(0, 50)}`);
  });
  const notify = { sendEmail: vi.fn(async () => fake.emailed ?? true) } as unknown as NotifyService;
  const sms: SmsProvider = {
    name: 'fake',
    send: vi.fn(async () => {
      if (fake.smsFails) throw new Error('gateway down');
    }),
  };
  const realtime = { sosAlert: vi.fn() } as unknown as RealtimeService;
  const locations = { stateOf: vi.fn(async () => fake.live ?? null) } as unknown as LocationService;
  const config = { get: (key: string) => (key === 'PUBLIC_API_URL' ? 'https://api.bhorsha.test' : undefined) } as unknown as ConfigService;
  const service = new SafetyService(notify, { query } as unknown as DataSource, sms, realtime, locations, config);
  return { service, outcome, sms, notify, realtime };
}

const ride = { id: 42, status: 'IN_PROGRESS', driver_id: 4 };
const MASKED = maskPhone('01712345678');

describe('SafetyService.triggerSos (R15)', () => {
  it('alerts ops, emails the inbox and texts the contact a tracking link', async () => {
    const { service, outcome, sms, realtime } = setup();
    const alert = await service.triggerSos(30, ride, 23.81, 90.41);
    expect(alert).toMatchObject({
      status: 'SENT', id: 77, ride_id: 42, sms: { status: 'SENT', to: MASKED }, emergency: { number: '999', call: 'tel:999' },
    });
    expect(alert.tracking_url).toMatch(/^https:\/\/api\.bhorsha\.test\/api\/v1\/track\/[A-Za-z0-9_-]{43}$/);
    expect(sms.send).toHaveBeenCalledWith('01712345678', expect.stringContaining(alert.tracking_url));
    expect(realtime.sosAlert).toHaveBeenCalledWith(expect.objectContaining({ id: 77, userId: 30, rideId: 42, lat: 23.81 }));
    expect(outcome[0]).toEqual([77, 'SENT', 'SENT', MASKED]);
  });

  it('still sends when the user saved no emergency contact', async () => {
    const { service, outcome, sms } = setup({ contactPhone: null });
    await expect(service.triggerSos(30, null)).resolves.toMatchObject({ sms: { status: 'NO_CONTACT', to: null } });
    expect(sms.send).not.toHaveBeenCalled();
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
});

describe('SafetyService.track (R15)', () => {
  const row = {
    ride_id: 42, lat: 23.81, lng: 90.41, created_at: new Date(), tracking_expires_at: new Date(), expired: false,
    person_first_name: 'Nusrat', ride_status: 'IN_PROGRESS', vehicle_type: 'CAR', driver_id: 4,
    vehicle_reg_no: 'DHAKA-METRO-GA-11-1111', driver_first_name: 'Karim',
  };

  it("shows the driver's live position while the ride is under way", async () => {
    const { service } = setup({ track: row, live: { lat: 23.9, lng: 90.5, at: Date.now() } });
    await expect(service.track(newTrackingToken())).resolves.toMatchObject({
      status: 'LIVE', person_first_name: 'Nusrat', position: { lat: 23.9, source: 'DRIVER_LIVE' },
      ride: { id: 42, vehicle_reg_no: 'DHAKA-METRO-GA-11-1111', driver_first_name: 'Karim' },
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
