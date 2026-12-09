import { validateEnv } from './env.validation.js';

const base = { DB_HOST: 'localhost', DB_USER: 'bhorsha', DB_NAME: 'bhorsha' };

describe('validateEnv: pricing settings (S11)', () => {
  it('are all optional', () => {
    expect(() => validateEnv(base)).not.toThrow();
  });

  it('accepts the documented values', () => {
    expect(() =>
      validateEnv({
        ...base,
        TRAVEL_SPEED_KMH_BIKE: '30',
        TRAVEL_SPEED_KMH_CAR: '30',
        TRAVEL_SPEED_KMH_CNG: '22.5',
        TRAFFIC_PEAK_HOURS: '7-10,17-21',
        TRAFFIC_PEAK_FACTOR: '1.6',
        SURGE_ENABLED: 'true',
        SURGE_STEP: '0.25',
      }),
    ).not.toThrow();
  });

  it.each([
    ['TRAVEL_SPEED_KMH_CAR', '0', 'TRAVEL_SPEED_KMH_CAR must be a speed in km/h from 5 to 120'],
    ['TRAVEL_SPEED_KMH_BIKE', 'fast', 'TRAVEL_SPEED_KMH_BIKE must be a speed in km/h from 5 to 120'],
    ['TRAVEL_SPEED_KMH_CNG', '200', 'TRAVEL_SPEED_KMH_CNG must be a speed in km/h from 5 to 120'],
    ['TRAFFIC_PEAK_FACTOR', '0.5', 'TRAFFIC_PEAK_FACTOR must be a number from 1 to 5'],
    ['TRAFFIC_PEAK_FACTOR', '9', 'TRAFFIC_PEAK_FACTOR must be a number from 1 to 5'],
    ['TRAFFIC_PEAK_HOURS', '10-7', 'TRAFFIC_PEAK_HOURS must be Dhaka hour ranges'],
    ['TRAFFIC_PEAK_HOURS', 'morning', 'TRAFFIC_PEAK_HOURS must be Dhaka hour ranges'],
    ['SURGE_ENABLED', 'yes', 'SURGE_ENABLED must be true or false'],
    ['SURGE_STEP', '0', 'SURGE_STEP must be above 0 and at most 1'],
    ['SURGE_STEP', '2', 'SURGE_STEP must be above 0 and at most 1'],
  ])('refuses %s=%j', (key, value, message) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(message);
  });
});

describe('validateEnv: flood settings (S12)', () => {
  it('accepts the documented values and leaving them out', () => {
    expect(() => validateEnv({ ...base, FLOOD_CORRIDOR_METERS: '50', DEEP_WATER_DEFAULT_HOURS: '3' })).not.toThrow();
    expect(() => validateEnv({ ...base, DEEP_WATER_DEFAULT_HOURS: '1.5' })).not.toThrow();
  });

  it.each([
    ['FLOOD_CORRIDOR_METERS', '-1'],
    ['FLOOD_CORRIDOR_METERS', 'wide'],
    ['FLOOD_CORRIDOR_METERS', '9000'],
    ['DEEP_WATER_DEFAULT_HOURS', '0'],
    ['DEEP_WATER_DEFAULT_HOURS', '100'],
  ])('refuses %s=%s', (key, value) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(key);
  });
});
