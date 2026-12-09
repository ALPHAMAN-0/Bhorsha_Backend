import { VehicleType } from '../fleet/vehicle-type.js';
import { parsePeakHours } from './peak-hours.js';
import { DefaultTravelTimeEstimator, dhakaHour } from './travel-time.js';

function estimator(settings: Record<string, string> = {}) {
  const config = { get: (key: string, fallback: unknown) => settings[key] ?? fallback };
  return new DefaultTravelTimeEstimator(config as never);
}

// Dhaka is UTC+6: 06:00Z is noon in Dhaka, 12:00Z is 18:00, 02:00Z is 08:00.
const MIDDAY = new Date('2026-12-01T06:00:00Z');
const EVENING_PEAK = new Date('2026-12-01T12:00:00Z');
const MORNING_PEAK = new Date('2026-12-01T02:00:00Z');

describe('dhakaHour', () => {
  it('is UTC+6, wrapping past midnight', () => {
    expect(dhakaHour(new Date('2026-12-01T00:00:00Z'))).toBe(6);
    expect(dhakaHour(new Date('2026-12-01T19:30:00Z'))).toBe(1);
  });
});

describe('DefaultTravelTimeEstimator', () => {
  it('is route km / speed in minutes outside the rush hours', () => {
    // CAR 30 km/h: 15 km is 30 min
    expect(estimator().predictMinutes({ vehicleType: VehicleType.CAR, routeKm: 15, at: MIDDAY })).toBe(30);
  });

  it('uses a slower speed for a CNG than for a car', () => {
    const e = estimator();
    expect(e.predictMinutes({ vehicleType: VehicleType.CNG, routeKm: 11, at: MIDDAY })).toBe(30); // 22 km/h
    expect(e.predictMinutes({ vehicleType: VehicleType.CAR, routeKm: 11, at: MIDDAY })).toBe(22);
  });

  it('multiplies by the peak factor in the morning and evening rush', () => {
    const e = estimator();
    for (const at of [MORNING_PEAK, EVENING_PEAK]) {
      expect(e.predictMinutes({ vehicleType: VehicleType.CAR, routeKm: 15, at })).toBe(48); // 30 x 1.6
    }
  });

  it('treats the end hour of a range as outside it', () => {
    expect(estimator().trafficFactor(new Date('2026-12-01T04:00:00Z'))).toBe(1); // 10:00
    expect(estimator().trafficFactor(new Date('2026-12-01T03:59:00Z'))).toBe(1.6); // 09:59
  });

  it('reads the speeds and peak hours from the settings', () => {
    const e = estimator({ TRAVEL_SPEED_KMH_CAR: '60', TRAFFIC_PEAK_HOURS: '12-13', TRAFFIC_PEAK_FACTOR: '2' });
    expect(e.predictMinutes({ vehicleType: VehicleType.CAR, routeKm: 30, at: MIDDAY })).toBe(60); // noon is peak
    expect(e.predictMinutes({ vehicleType: VehicleType.CAR, routeKm: 30, at: MORNING_PEAK })).toBe(30);
  });

  it('falls back to the default peak hours when the setting is not valid', () => {
    expect(estimator({ TRAFFIC_PEAK_HOURS: 'rush' }).trafficFactor(MORNING_PEAK)).toBe(1.6);
  });

  it('never predicts less than one minute and rounds up', () => {
    const e = estimator();
    expect(e.predictMinutes({ vehicleType: VehicleType.CAR, routeKm: 0.01, at: MIDDAY })).toBe(1);
    expect(e.predictMinutes({ vehicleType: VehicleType.CAR, routeKm: 5.1, at: MIDDAY })).toBe(11); // 10.2
  });
});

describe('parsePeakHours', () => {
  it('reads ranges', () => {
    expect(parsePeakHours('7-10,17-21')).toEqual([
      { from: 7, to: 10 },
      { from: 17, to: 21 },
    ]);
    expect(parsePeakHours(' 0 - 24 ')).toEqual([{ from: 0, to: 24 }]);
  });

  it.each(['', '7', '10-7', '7-7', '24-25', '7-10,', 'a-b', '7-10;17-21', 5, null, undefined])(
    'refuses %j',
    (text) => {
      expect(parsePeakHours(text)).toBeNull();
    },
  );
});
