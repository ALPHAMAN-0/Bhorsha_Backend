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
