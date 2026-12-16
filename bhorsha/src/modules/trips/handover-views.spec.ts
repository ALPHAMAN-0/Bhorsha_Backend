import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { maySeeHandover, toHandoverView, type HandoverRow } from './handover-views.js';
import type { LegRow } from './ride-legs.queries.js';

const ride = (over: Partial<HandoverRow> = {}): HandoverRow => ({
  ride_id: 9, status: 'IN_PROGRESS', vehicle_type: 'CAR', driver_id: 7, cancel_reason: null, rider_ids: [30], ...over,
});
const leg = (over: Partial<LegRow> = {}): LegRow => ({
  leg_no: 1, driver_id: 4, vehicle_id: 40, started_at: new Date('2026-12-16T08:00:00Z'),
  broke_down_at: new Date('2026-12-16T08:20:00Z'), breakdown_lat: '23.818000', breakdown_lng: '90.400000', breakdown_note: null, ...over,
});
const as = (id: number, role: Role): AuthUser => ({ id, role, suspendedUntil: null });

describe('handover views (R13)', () => {
  it('says NONE for a ride that never broke down', () => {
    expect(toHandoverView(ride(), [])).toMatchObject({ handover_status: 'NONE', legs: [], deadline: null });
  });

  it('counts down while the ride waits for a driver', () => {
    const view = toHandoverView(ride({ status: 'AWAITING_HANDOVER' }), [leg()], new Date('2026-12-16T08:24:00Z'));
    expect(view).toMatchObject({ handover_status: 'WAITING', seconds_left: 360 });
    expect(view.deadline?.toISOString()).toBe('2026-12-16T08:30:00.000Z');
    expect(view.legs[0].breakdown).toEqual({ lat: 23.818, lng: 90.4 });
  });

  it('says TAKEN once another driver drives on, and FAILED when nobody did', () => {
    const legs = [leg(), leg({ leg_no: 2, driver_id: 7, broke_down_at: null, breakdown_lat: null, breakdown_lng: null })];
    expect(toHandoverView(ride(), legs).handover_status).toBe('TAKEN');
    const failed = ride({ status: 'CANCELLED', cancel_reason: 'HANDOVER_FAILED', driver_id: 4 });
    expect(toHandoverView(failed, [leg()])).toMatchObject({ handover_status: 'FAILED', seconds_left: null });
  });

  it('shows the handover to the riders, every driver of the ride and staff only', () => {
    const legs = [leg(), leg({ leg_no: 2, driver_id: 7 })];
    expect(maySeeHandover(as(30, Role.RIDER), ride(), legs)).toBe(true);
    expect(maySeeHandover(as(4, Role.DRIVER), ride(), legs)).toBe(true); // drove leg 1
    expect(maySeeHandover(as(1, Role.SUPPORT), ride(), legs)).toBe(true);
    expect(maySeeHandover(as(31, Role.RIDER), ride(), legs)).toBe(false);
    expect(maySeeHandover(as(8, Role.DRIVER), ride(), legs)).toBe(false);
  });
});
