import { validateEnv } from './env.validation.js';

const base = { DB_HOST: 'localhost', DB_USER: 'bhorsha', DB_NAME: 'bhorsha' };

describe('validateEnv: DRIVER_OFFLINE_AFTER_SECONDS', () => {
  it('is optional', () => {
    expect(() => validateEnv(base)).not.toThrow();
  });

  it('accepts a whole number of seconds, at least 30', () => {
    expect(() =>
      validateEnv({ ...base, DRIVER_OFFLINE_AFTER_SECONDS: '120' }),
    ).not.toThrow();
    expect(() =>
      validateEnv({ ...base, DRIVER_OFFLINE_AFTER_SECONDS: '30' }),
    ).not.toThrow();
  });

  it.each(['10', '90.5', 'two minutes', ''])('refuses %j', (value) => {
    expect(() =>
      validateEnv({ ...base, DRIVER_OFFLINE_AFTER_SECONDS: value }),
    ).toThrow(
      'DRIVER_OFFLINE_AFTER_SECONDS must be a whole number of seconds, at least 30',
    );
  });
});

describe('validateEnv: money settings', () => {
  it('accepts the defaults and sensible values', () => {
    expect(() =>
      validateEnv({
        ...base,
        COMMISSION_BPS: '1500',
        DRIVER_DUES_LIMIT_TK: '2000',
        MAX_CHANGE_TK: '1000',
        CHANGE_AS_CREDIT: 'true',
      }),
    ).not.toThrow();
    expect(() =>
      validateEnv({
        ...base,
        COMMISSION_BPS: '0',
        DRIVER_DUES_LIMIT_TK: '0.5',
      }),
    ).not.toThrow();
  });

  it.each([
    ['COMMISSION_BPS', '10001', 'COMMISSION_BPS must be a whole number'],
    ['COMMISSION_BPS', '15%', 'COMMISSION_BPS must be a whole number'],
    [
      'DRIVER_DUES_LIMIT_TK',
      '-5',
      'DRIVER_DUES_LIMIT_TK must be an amount in Tk',
    ],
    [
      'DRIVER_DUES_LIMIT_TK',
      '20.555',
      'DRIVER_DUES_LIMIT_TK must be an amount in Tk',
    ],
    ['MAX_CHANGE_TK', '0', 'MAX_CHANGE_TK must be an amount in Tk above 0'],
    ['CHANGE_AS_CREDIT', 'yes', 'CHANGE_AS_CREDIT must be true or false'],
  ])('refuses %s=%j', (key, value, message) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(message);
  });
});
