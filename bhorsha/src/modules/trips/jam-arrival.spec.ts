import { DROP_RADIUS_M, reachedDropoffAt } from './jam-arrival.js';

const PICKED_UP = new Date('2026-12-05T06:00:00Z');
const DROPPED = new Date('2026-12-05T07:00:00Z');
const at = (minutes: number) => new Date(PICKED_UP.getTime() + minutes * 60_000);
const DROP = { lat: 23.79, lng: 90.41 };
// 0.001 degrees of latitude is about 111 m; 0.002 is about 222 m.
const crumb = (minutes: number, dLat: number) => ({ lat: DROP.lat + dLat, lng: DROP.lng, recordedAt: at(minutes) });

describe('reachedDropoffAt', () => {
  it('is the first breadcrumb within 150 m of the drop-off point', () => {
    const crumbs = [crumb(5, 0.02), crumb(30, 0.002), crumb(35, 0.001), crumb(36, 0)];
    expect(reachedDropoffAt(crumbs, DROP, PICKED_UP, DROPPED)).toEqual(at(35));
  });

  it('is not moved later when the driver waits at the destination before pressing drop-off', () => {
    const arrived = [crumb(30, 0.0005), crumb(45, 0.0005), crumb(59, 0.0005)];
    expect(reachedDropoffAt(arrived, DROP, PICKED_UP, DROPPED)).toEqual(at(30));
  });

  it('is null with no breadcrumbs, or none near the drop-off point', () => {
    expect(reachedDropoffAt([], DROP, PICKED_UP, DROPPED)).toBeNull();
    expect(reachedDropoffAt([crumb(10, 0.01), crumb(40, 0.01)], DROP, PICKED_UP, DROPPED)).toBeNull();
  });

  it('ignores breadcrumbs from before the pickup, and never answers later than the drop-off', () => {
    expect(reachedDropoffAt([crumb(-5, 0)], DROP, PICKED_UP, DROPPED)).toBeNull();
    expect(reachedDropoffAt([crumb(90, 0)], DROP, PICKED_UP, DROPPED)).toBeNull();
    expect(reachedDropoffAt([{ ...crumb(0, 0), recordedAt: DROPPED }], DROP, PICKED_UP, DROPPED)).toEqual(DROPPED);
  });

  it('finds the earliest even when the rows come unordered', () => {
    expect(reachedDropoffAt([crumb(50, 0), crumb(20, 0)], DROP, PICKED_UP, DROPPED)).toEqual(at(20));
  });

  it('uses a 150 m radius', () => {
    expect(DROP_RADIUS_M).toBe(150);
    expect(reachedDropoffAt([crumb(10, 0.0013)], DROP, PICKED_UP, DROPPED)).toEqual(at(10)); // about 144 m
    expect(reachedDropoffAt([crumb(10, 0.0014)], DROP, PICKED_UP, DROPPED)).toBeNull(); // about 156 m
  });

  it('takes dates sent as text', () => {
    const text = [{ lat: DROP.lat, lng: DROP.lng, recordedAt: at(12).toISOString() as unknown as Date }];
    expect(reachedDropoffAt(text, DROP, PICKED_UP.toISOString() as unknown as Date, DROPPED)).toEqual(at(12));
  });
});
