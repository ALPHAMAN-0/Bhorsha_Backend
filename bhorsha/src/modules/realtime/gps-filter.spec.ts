import { gpsRejection, haversineKm, MAX_ACCURACY_M } from './gps-filter.js';

const NOW = Date.parse('2026-12-08T10:00:00Z');
// 0.001 degrees of latitude is about 111 m.
const last = (secondsAgo: number) => ({ lat: 23.78, lng: 90.4, at: NOW - secondsAgo * 1000 });

describe('gpsRejection', () => {
  it('accepts a plain reading with no accuracy and no earlier point', () => {
    expect(gpsRejection({ lat: 23.78, lng: 90.4 }, null, NOW)).toBeNull();
  });

  it('accepts exactly 50 m and refuses worse', () => {
    expect(gpsRejection({ lat: 23.78, lng: 90.4, accuracyM: MAX_ACCURACY_M }, null, NOW)).toBeNull();
    expect(gpsRejection({ lat: 23.78, lng: 90.4, accuracyM: 50.1 }, null, NOW)).toMatch(/accuracy/);
  });

  it('treats a null accuracy like a missing one (the old driver app)', () => {
    expect(gpsRejection({ lat: 1, lng: 1, accuracyM: null, isMock: null }, null, NOW)).toBeNull();
  });

  it('refuses mock locations', () => {
    expect(gpsRejection({ lat: 23.78, lng: 90.4, isMock: true }, null, NOW)).toMatch(/Mock/);
    expect(gpsRejection({ lat: 23.78, lng: 90.4, isMock: false }, null, NOW)).toBeNull();
  });

  it('accepts a normal city speed', () => {
    // 111 m in 10 s is 40 km/h
    expect(gpsRejection({ lat: 23.781, lng: 90.4 }, last(10), NOW)).toBeNull();
  });

  it('refuses a jump above 150 km/h', () => {
    // 1.1 km in 10 s is 400 km/h
    expect(gpsRejection({ lat: 23.79, lng: 90.4 }, last(10), NOW)).toMatch(/Impossible speed/);
  });

  it('refuses a jump a second after the last point, and never divides by zero', () => {
    expect(gpsRejection({ lat: 23.79, lng: 90.4 }, last(0), NOW)).toMatch(/Impossible speed/);
    expect(gpsRejection({ lat: 23.78, lng: 90.4 }, last(0), NOW)).toBeNull();
  });

  it('does not compare with an old point: a long silence may hide a long drive', () => {
    expect(gpsRejection({ lat: 24.5, lng: 90.4 }, last(300), NOW)).toBeNull();
  });

  it('ignores a last point in the future (clock skew)', () => {
    expect(gpsRejection({ lat: 24.5, lng: 90.4 }, last(-5), NOW)).toBeNull();
  });

  it('takes the last time as a Date too', () => {
    const point = { lat: 23.78, lng: 90.4, at: new Date(NOW - 10_000) };
    expect(gpsRejection({ lat: 23.79, lng: 90.4 }, point, NOW)).toMatch(/Impossible speed/);
  });
});

describe('haversineKm', () => {
  it('is 0 for the same point and about 111 km per degree of latitude', () => {
    expect(haversineKm({ lat: 23.78, lng: 90.4 }, { lat: 23.78, lng: 90.4 })).toBe(0);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
  });
});
