import { VehicleType } from '../fleet/vehicle-type.js';
import {
  type FloodReportRow,
  isConfirmed,
  isLive,
  netConfirmations,
  toFloodHazard,
  toFloodReportView,
  toStaffFloodReportView,
} from './flood-report.js';

const now = new Date('2026-07-01T10:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

const row = (over: Partial<FloodReportRow> = {}): FloodReportRow => ({
  id: 7,
  reporter_id: 12,
  lat: '23.780000',
  lng: '90.410000',
  note: null,
  trusted: false,
  expires_at: new Date(minutesAgo(10).getTime() + 3 * 3_600_000),
  removed_at: null,
  removed_by: null,
  removal_reason: null,
  created_at: minutesAgo(10),
  confirms: 0,
  denies: 0,
  ...over,
});

describe('the confirmation rule (README §15)', () => {
  it('needs 3 people, the reporter included, net of denials', () => {
    expect(netConfirmations(row())).toBe(1);
    expect(isConfirmed(row({ confirms: 1 }))).toBe(false);
    expect(isConfirmed(row({ confirms: 2 }))).toBe(true);
    expect(isConfirmed(row({ confirms: 2, denies: 1 }))).toBe(false);
    expect(isConfirmed(row({ confirms: 4, denies: 2 }))).toBe(true);
  });

  it('a trusted reporter confirms on their own', () => {
    expect(isConfirmed(row({ trusted: true }))).toBe(true);
    expect(isConfirmed(row({ trusted: true, denies: 3 }))).toBe(true);
  });

  it('a report is live until it expires or is removed', () => {
    expect(isLive(row(), now)).toBe(true);
    expect(isLive(row({ expires_at: minutesAgo(1) }), now)).toBe(false);
    expect(isLive(row({ removed_at: minutesAgo(1) }), now)).toBe(false);
  });
});

describe('views', () => {
  it('riders see no reporter id, only whether it is theirs, and whether voting is open', () => {
    const view = toFloodReportView(row({ confirms: 2, my_vote: null }), 12, now);
    expect(view).toMatchObject({ id: 7, lat: 23.78, lng: 90.41, confirmed: true, confirmations: 3, mine: true, voting_open: true });
    expect(view).not.toHaveProperty('reporter_id');
    expect(toFloodReportView(row({ created_at: minutesAgo(61) }), 5, now)).toMatchObject({ mine: false, voting_open: false });
  });

  it('staff see the reporter and the removal', () => {
    const removed = row({ removed_at: minutesAgo(1), removed_by: 1, removal_reason: 'Dry road' });
    const view = toStaffFloodReportView(removed, now);
    expect(view).toMatchObject({ reporter_id: 12, active: false, removed_by: 1, removal_reason: 'Dry road' });
    expect(view).not.toHaveProperty('mine');
  });

  it('a report becomes a bike ban at its point, named by the note or the coordinates', () => {
    expect(toFloodHazard(row())).toEqual({
      source: 'report:7',
      area: { kind: 'circle', center: { lat: 23.78, lng: 90.41 }, radiusM: 0 },
      bans: [VehicleType.BIKE],
      description: '23.7800, 90.4100',
    });
    expect(toFloodHazard(row({ note: 'Bijoy Sarani' })).description).toBe('Bijoy Sarani');
  });
});
