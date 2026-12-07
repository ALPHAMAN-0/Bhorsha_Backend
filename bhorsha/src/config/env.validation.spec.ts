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

describe('validateEnv: payments', () => {
  const bkash = {
    PAYMENT_PROVIDER: 'bkash',
    BKASH_BASE_URL: 'https://tokenized.sandbox.bka.sh/v1.2.0-beta',
    BKASH_APP_KEY: 'app-key',
    BKASH_APP_SECRET: 'app-secret',
    BKASH_USERNAME: 'merchant',
    BKASH_PASSWORD: 'merchant-password',
  };

  it('defaults to the fake provider outside production', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() =>
      validateEnv({
        ...base,
        PAYMENT_PROVIDER: 'fake',
        PAYMENT_RETURN_URL: 'http://localhost:3003/payments/return',
        PUBLIC_API_URL: 'http://localhost:3000',
        PAYMENT_EXPIRE_MINUTES: '30',
      }),
    ).not.toThrow();
  });

  it('accepts bKash with all its settings', () => {
    expect(() => validateEnv({ ...base, ...bkash })).not.toThrow();
  });

  it('needs every bKash setting, and an https base URL', () => {
    expect(() => validateEnv({ ...base, ...bkash, BKASH_APP_SECRET: '' })).toThrow(
      'BKASH_APP_SECRET is required when PAYMENT_PROVIDER=bkash',
    );
    expect(() =>
      validateEnv({ ...base, ...bkash, BKASH_BASE_URL: 'http://tokenized.sandbox.bka.sh' }),
    ).toThrow('BKASH_BASE_URL must be the https URL');
    // The credentials are sent there: only a bka.sh host.
    expect(() =>
      validateEnv({ ...base, ...bkash, BKASH_BASE_URL: 'https://tokenized.sandbox.bka.sh.evil.example/v1.2.0-beta' }),
    ).toThrow('on a bka.sh host');
  });

  it('needs bKash and https return pages in production; the fake only by explicit opt-in', () => {
    const production = { ...base, NODE_ENV: 'production', PAYMENT_RETURN_URL: 'https://app.bhorsha.com/payments/return' };
    expect(() => validateEnv({ ...production })).toThrow('PAYMENT_PROVIDER must be bkash in production');
    expect(() => validateEnv({ ...production, PAYMENT_PROVIDER: 'fake' })).toThrow('PAYMENT_PROVIDER must be bkash in production');
    expect(() => validateEnv({ ...production, ...bkash })).not.toThrow();
    expect(() => validateEnv({ ...production, ...bkash, PAYMENT_RETURN_URL: 'http://app.bhorsha.com/return' })).toThrow(
      'PAYMENT_RETURN_URL must be set to an https URL in production',
    );
    const demo = { ...production, PAYMENT_PROVIDER: 'fake', ALLOW_FAKE_PAYMENTS: 'true' };
    expect(() => validateEnv(demo)).toThrow('PUBLIC_API_URL must be set to an https URL');
    expect(() => validateEnv({ ...demo, PUBLIC_API_URL: 'https://api.bhorsha.com' })).not.toThrow();
  });

  it.each([
    ['PAYMENT_PROVIDER', 'stripe', 'PAYMENT_PROVIDER must be fake or bkash'],
    ['PAYMENT_RETURN_URL', 'javascript:alert(1)', 'PAYMENT_RETURN_URL must be an http(s) URL'],
    ['PUBLIC_API_URL', 'localhost:3000', 'PUBLIC_API_URL must be an http(s) URL'],
    ['PAYMENT_EXPIRE_MINUTES', '2', 'PAYMENT_EXPIRE_MINUTES must be a whole number'],
    ['PAYMENT_EXPIRE_MINUTES', '30.5', 'PAYMENT_EXPIRE_MINUTES must be a whole number'],
  ])('refuses %s=%j', (key, value, message) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(message);
  });
});
