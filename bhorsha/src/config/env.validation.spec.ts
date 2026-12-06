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
