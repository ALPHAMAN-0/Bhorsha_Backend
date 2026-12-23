import { validateEnv } from './env.validation.js';

const base = { DB_HOST: 'localhost', DB_USER: 'bhorsha', DB_NAME: 'bhorsha' };
/** What every production configuration needs besides payments and SMS. */
const productionBasics = {
  NODE_ENV: 'production', JWT_ACCESS_SECRET: 'p'.repeat(40), TRUST_PROXY: '1',
  CORS_ORIGINS: 'https://app.bhorsha.com', PUBLIC_API_URL: 'https://api.bhorsha.com',
};

describe('validateEnv: WEB_GATEWAY_SECRET', () => {
  it('is optional, and long when it is set', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() => validateEnv({ ...base, WEB_GATEWAY_SECRET: '' })).not.toThrow();
    expect(() => validateEnv({ ...base, WEB_GATEWAY_SECRET: 'g'.repeat(32) })).not.toThrow();
    expect(() => validateEnv({ ...base, WEB_GATEWAY_SECRET: 'too-short' })).toThrow('WEB_GATEWAY_SECRET must have at least 32 characters');
  });
});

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
    const production = {
      ...base,
      ...productionBasics,
      ALLOW_CONSOLE_SMS: 'true',
      PAYMENT_RETURN_URL: 'https://app.bhorsha.com/payments/return',
    };
    expect(() => validateEnv({ ...production })).toThrow('PAYMENT_PROVIDER must be bkash in production');
    expect(() => validateEnv({ ...production, PAYMENT_PROVIDER: 'fake' })).toThrow('PAYMENT_PROVIDER must be bkash in production');
    expect(() => validateEnv({ ...production, ...bkash })).not.toThrow();
    expect(() => validateEnv({ ...production, ...bkash, PAYMENT_RETURN_URL: 'http://app.bhorsha.com/return' })).toThrow(
      'PAYMENT_RETURN_URL must be set to an https URL in production',
    );
    expect(() => validateEnv({ ...production, ...bkash, DRIVER_PAYMENT_RETURN_URL: 'http://driver.bhorsha.com/return' })).toThrow(
      'DRIVER_PAYMENT_RETURN_URL must be an https URL in production',
    );
    expect(() => validateEnv({ ...production, ...bkash, DRIVER_PAYMENT_RETURN_URL: 'https://driver.bhorsha.com/return' })).not.toThrow();
    expect(() => validateEnv({ ...production, PAYMENT_PROVIDER: 'fake', ALLOW_FAKE_PAYMENTS: 'true' })).not.toThrow();
  });

  it('needs the public address of the API in production, whoever takes the payments: the SOS link is built from it', () => {
    const production = { ...base, ...productionBasics, ALLOW_CONSOLE_SMS: 'true', PAYMENT_RETURN_URL: 'https://app.bhorsha.com/payments/return' };
    for (const provider of [bkash, { PAYMENT_PROVIDER: 'fake', ALLOW_FAKE_PAYMENTS: 'true' }]) {
      for (const address of [undefined, '', 'http://api.bhorsha.com']) {
        expect(() => validateEnv({ ...production, ...provider, PUBLIC_API_URL: address })).toThrow(
          'PUBLIC_API_URL must be set to an https URL in production',
        );
      }
      expect(() => validateEnv({ ...production, ...provider })).not.toThrow();
    }
  });

  it.each([
    ['PAYMENT_PROVIDER', 'stripe', 'PAYMENT_PROVIDER must be fake or bkash'],
    ['PAYMENT_RETURN_URL', 'javascript:alert(1)', 'PAYMENT_RETURN_URL must be an http(s) URL'],
    ['DRIVER_PAYMENT_RETURN_URL', 'localhost:3003', 'DRIVER_PAYMENT_RETURN_URL must be an http(s) URL'],
    ['PUBLIC_API_URL', 'localhost:3000', 'PUBLIC_API_URL must be an http(s) URL'],
    ['PAYMENT_EXPIRE_MINUTES', '2', 'PAYMENT_EXPIRE_MINUTES must be a whole number'],
    ['PAYMENT_EXPIRE_MINUTES', '30.5', 'PAYMENT_EXPIRE_MINUTES must be a whole number'],
    ['RECONCILE_CATCHUP_DAYS', '0', 'RECONCILE_CATCHUP_DAYS must be a whole number of days from 1 to 60'],
    ['RECONCILE_CATCHUP_DAYS', '61', 'RECONCILE_CATCHUP_DAYS must be a whole number of days from 1 to 60'],
    ['REFUND_STUCK_AFTER_HOURS', '0', 'REFUND_STUCK_AFTER_HOURS must be a whole number of hours from 1 to 720'],
    ['REFUND_STUCK_AFTER_HOURS', 'two days', 'REFUND_STUCK_AFTER_HOURS must be a whole number of hours from 1 to 720'],
  ])('refuses %s=%j', (key, value, message) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(message);
  });
});

describe('validateEnv: logins and phone codes (S5)', () => {
  const bkashProduction = {
    ...base,
    ...productionBasics,
    PAYMENT_PROVIDER: 'bkash',
    BKASH_BASE_URL: 'https://tokenized.sandbox.bka.sh/v1.2.0-beta',
    BKASH_APP_KEY: 'k',
    BKASH_APP_SECRET: 's',
    BKASH_USERNAME: 'u',
    BKASH_PASSWORD: 'p',
    PAYMENT_RETURN_URL: 'https://app.bhorsha.com/payments/return',
  };

  it('accepts the defaults, an empty value and sensible numbers', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() =>
      validateEnv({
        ...base,
        JWT_REFRESH_TTL_DAYS: '30',
        LOGIN_FAILURES_PER_PHONE: '5',
        LOGIN_FAILURES_PER_IP: '',
        OTP_SENDS_PER_PHONE_HOUR: '5',
        OTP_SENDS_PER_IP_HOUR: '100000',
        SMS_PROVIDER: 'console',
        ALLOW_CONSOLE_SMS: 'false',
      }),
    ).not.toThrow();
  });

  it.each([
    ['JWT_REFRESH_TTL_DAYS', '0', 'JWT_REFRESH_TTL_DAYS must be a whole number of days from 1 to 365'],
    ['JWT_REFRESH_TTL_DAYS', '7.5', 'JWT_REFRESH_TTL_DAYS must be a whole number of days from 1 to 365'],
    ['LOGIN_FAILURES_PER_PHONE', '1', 'LOGIN_FAILURES_PER_PHONE must be a whole number from 3 to 20'],
    ['LOGIN_FAILURES_PER_IP', 'many', 'LOGIN_FAILURES_PER_IP must be a whole number from 5 to 100000'],
    ['OTP_SENDS_PER_PHONE_HOUR', '50', 'OTP_SENDS_PER_PHONE_HOUR must be a whole number from 1 to 20'],
    ['OTP_SENDS_PER_IP_HOUR', '-1', 'OTP_SENDS_PER_IP_HOUR must be a whole number from 1 to 100000'],
    ['SMS_PROVIDER', 'twilio', 'SMS_PROVIDER must be console'],
    ['ALLOW_CONSOLE_SMS', 'yes', 'ALLOW_CONSOLE_SMS must be true or false'],
  ])('refuses %s=%j', (key, value, message) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(message);
  });

  it('keeps codes out of the production log unless the console provider is allowed', () => {
    expect(() => validateEnv(bkashProduction)).toThrow('The console SMS provider writes sign-up codes to the log');
    expect(() => validateEnv({ ...bkashProduction, SMS_PROVIDER: 'console' })).toThrow(
      'The console SMS provider writes sign-up codes to the log',
    );
    expect(() => validateEnv({ ...bkashProduction, ALLOW_CONSOLE_SMS: 'true' })).not.toThrow();
  });
});

describe('validateEnv: secrets and the client address in production (S5)', () => {
  const ready = {
    ...base,
    ...productionBasics,
    ALLOW_CONSOLE_SMS: 'true',
    PAYMENT_PROVIDER: 'fake',
    ALLOW_FAKE_PAYMENTS: 'true',
    PAYMENT_RETURN_URL: 'https://app.bhorsha.com/payments/return',
  };

  it('accepts a complete production configuration', () => {
    expect(() => validateEnv(ready)).not.toThrow();
    expect(() => validateEnv({ ...ready, TRUST_PROXY: '0', BCRYPT_ROUNDS: '13' })).not.toThrow();
  });

  it.each([
    ['JWT_ACCESS_SECRET', undefined, 'JWT_ACCESS_SECRET must be a random string of at least 32 characters'],
    ['JWT_ACCESS_SECRET', 'short-secret', 'JWT_ACCESS_SECRET must be a random string of at least 32 characters'],
    ['JWT_ACCESS_SECRET', 'change-me-to-a-long-random-string', 'JWT_ACCESS_SECRET must be a random string'],
    ['BCRYPT_ROUNDS', '10', 'BCRYPT_ROUNDS must be at least 12 in production'],
    ['BCRYPT_ROUNDS', 'twelve', 'BCRYPT_ROUNDS must be at least 12 in production'],
    ['TRUST_PROXY', undefined, 'TRUST_PROXY must be set in production'],
    ['TRUST_PROXY', '', 'TRUST_PROXY must be set in production'],
  ])('refuses %s=%j', (key, value, message) => {
    expect(() => validateEnv({ ...ready, [key]: value })).toThrow(message);
  });

  it('asks none of this outside production', () => {
    expect(() => validateEnv({ ...base, JWT_ACCESS_SECRET: 'dev', BCRYPT_ROUNDS: '4' })).not.toThrow();
  });
});

describe('validateEnv: cancellation fee', () => {
  it('accepts the defaults and per-vehicle fees', () => {
    expect(() =>
      validateEnv({
        ...base,
        CANCEL_FREE_WINDOW_SECONDS: '120',
        CANCEL_ETA_GROWTH_SECONDS: '300',
        CANCELLATION_FEE_TK: '30',
        CANCELLATION_FEE_TK_BIKE: '15.50',
        CANCELLATION_FEE_TK_CNG: '0',
        PICKUP_ETA_SPEED_KMH: '20',
      }),
    ).not.toThrow();
  });

  it.each([
    ['CANCEL_FREE_WINDOW_SECONDS', '-1', 'CANCEL_FREE_WINDOW_SECONDS must be a whole number'],
    ['CANCEL_FREE_WINDOW_SECONDS', '2 min', 'CANCEL_FREE_WINDOW_SECONDS must be a whole number'],
    ['CANCEL_ETA_GROWTH_SECONDS', '5', 'CANCEL_ETA_GROWTH_SECONDS must be a whole number'],
    ['PICKUP_ETA_SPEED_KMH', '0', 'PICKUP_ETA_SPEED_KMH must be a whole number'],
    ['CANCELLATION_FEE_TK', '-5', 'CANCELLATION_FEE_TK must be an amount in Tk'],
    ['CANCELLATION_FEE_TK', '30.555', 'CANCELLATION_FEE_TK must be an amount in Tk'],
    ['CANCELLATION_FEE_TK_CAR', 'free', 'CANCELLATION_FEE_TK_CAR must be an amount in Tk'],
  ])('refuses %s=%j', (key, value, message) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(message);
  });
});

describe('validateEnv: live tracking (S9)', () => {
  it('needs no Redis: it is optional and an empty value means memory', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() => validateEnv({ ...base, REDIS_URL: '' })).not.toThrow();
  });

  it.each(['redis://localhost:6379', 'rediss://default:secret@eu1-example.upstash.io:6379'])('accepts REDIS_URL %s', (url) => {
    expect(() => validateEnv({ ...base, REDIS_URL: url })).not.toThrow();
  });

  it.each(['localhost:6379', 'http://localhost:6379', 'not a url'])('refuses REDIS_URL %j', (url) => {
    expect(() => validateEnv({ ...base, REDIS_URL: url })).toThrow('REDIS_URL must be a redis:// or rediss:// URL');
  });

  it('accepts a stale time from 5 to 600 seconds and refuses the rest', () => {
    expect(() => validateEnv({ ...base, REALTIME_STALE_SECONDS: '5' })).not.toThrow();
    expect(() => validateEnv({ ...base, REALTIME_STALE_SECONDS: '600' })).not.toThrow();
    for (const value of ['4', '601', '15.5', 'soon']) {
      expect(() => validateEnv({ ...base, REALTIME_STALE_SECONDS: value })).toThrow('REALTIME_STALE_SECONDS');
    }
  });
});

describe('validateEnv: dispatch settings (S10)', () => {
  it('are optional', () => {
    expect(() => validateEnv(base)).not.toThrow();
  });

  it('accepts the documented values', () => {
    expect(() =>
      validateEnv({
        ...base,
        DISPATCH_ENABLED: 'false',
        DISPATCH_OFFER_SECONDS: '12',
        DISPATCH_SEQUENTIAL_OFFERS: '3',
        DISPATCH_WAVE_SIZE: '3',
        DISPATCH_RADIUS_KM: '3',
        DISPATCH_WIDE_RADIUS_KM: '5',
      }),
    ).not.toThrow();
  });

  it.each([
    ['DISPATCH_ENABLED', 'yes', 'DISPATCH_ENABLED must be true or false'],
    ['DISPATCH_OFFER_SECONDS', '1', 'DISPATCH_OFFER_SECONDS must be a whole number of seconds from 3 to 120'],
    ['DISPATCH_OFFER_SECONDS', 'soon', 'DISPATCH_OFFER_SECONDS must be'],
    ['DISPATCH_SEQUENTIAL_OFFERS', '0', 'DISPATCH_SEQUENTIAL_OFFERS must be a whole number from 1 to 10'],
    ['DISPATCH_WAVE_SIZE', '11', 'DISPATCH_WAVE_SIZE must be a whole number from 1 to 10'],
    ['DISPATCH_RADIUS_KM', '0', 'DISPATCH_RADIUS_KM must be'],
  ])('refuses %s=%j', (key, value, message) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(message);
  });

  it('refuses a wide radius smaller than the radius', () => {
    expect(() => validateEnv({ ...base, DISPATCH_RADIUS_KM: '5', DISPATCH_WIDE_RADIUS_KM: '3' })).toThrow(
      'DISPATCH_WIDE_RADIUS_KM must not be smaller than DISPATCH_RADIUS_KM',
    );
  });
});

describe('validateEnv: Redis over TLS and CORS in production', () => {
  const production = {
    ...base,
    ...productionBasics,
    ALLOW_CONSOLE_SMS: 'true',
    PAYMENT_PROVIDER: 'fake',
    ALLOW_FAKE_PAYMENTS: 'true',
    PAYMENT_RETURN_URL: 'https://app.bhorsha.com/payments/return',
  };

  it('refuses a plain redis:// URL in production, with a clear message', () => {
    expect(() => validateEnv({ ...production, REDIS_URL: 'redis://default:secret@cache.example.com:6379' })).toThrow(
      'REDIS_URL must be a rediss:// (TLS) URL in production',
    );
  });

  it('accepts rediss:// in production, and no Redis at all', () => {
    expect(() => validateEnv({ ...production, REDIS_URL: 'rediss://default:secret@cache.example.com:6379' })).not.toThrow();
    expect(() => validateEnv({ ...production, REDIS_URL: '' })).not.toThrow();
    expect(() => validateEnv(production)).not.toThrow();
  });

  it('does not put the Redis password in the error', () => {
    try {
      validateEnv({ ...production, REDIS_URL: 'redis://default:hunter2@cache.example.com:6379' });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain('hunter2');
    }
  });

  it('keeps redis:// for development and tests', () => {
    expect(() => validateEnv({ ...base, REDIS_URL: 'redis://localhost:6379' })).not.toThrow();
    expect(() => validateEnv({ ...base, NODE_ENV: 'test', REDIS_URL: 'redis://localhost:6379' })).not.toThrow();
  });

  it('needs CORS_ORIGINS in production (no localhost fallback), as http(s) origins', () => {
    const { CORS_ORIGINS: _unset, ...without } = production;
    expect(() => validateEnv(without)).toThrow('CORS_ORIGINS must be set in production');
    expect(() => validateEnv({ ...production, CORS_ORIGINS: '' })).toThrow('CORS_ORIGINS must be set in production');
    expect(() => validateEnv({ ...production, CORS_ORIGINS: ' , ' })).toThrow('CORS_ORIGINS must be set in production');
    expect(() => validateEnv({ ...production, CORS_ORIGINS: 'https://a.example.com, https://b.example.com' })).not.toThrow();
    expect(() => validateEnv({ ...production, CORS_ORIGINS: 'https://a.example.com,capacitor://localhost,http://localhost' })).not.toThrow();
    expect(() => validateEnv({ ...production, CORS_ORIGINS: 'app.bhorsha.com' })).toThrow('CORS_ORIGINS');
    expect(() => validateEnv(base)).not.toThrow(); // development still falls back to the local driver app
  });

  it('accepts a breadcrumb retention of 1 to 3650 whole days', () => {
    for (const value of ['1', '90', '3650']) {
      expect(() => validateEnv({ ...base, BREADCRUMB_RETENTION_DAYS: value })).not.toThrow();
    }
    for (const value of ['0', '3651', '-1', '90.5', 'forever']) {
      expect(() => validateEnv({ ...base, BREADCRUMB_RETENTION_DAYS: value })).toThrow('BREADCRUMB_RETENTION_DAYS');
    }
  });
});

describe('validateEnv: DB_CONNECTION_TIMEOUT_MS', () => {
  it('is optional and accepts 1000 to 120000 milliseconds', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() => validateEnv({ ...base, DB_CONNECTION_TIMEOUT_MS: '10000' })).not.toThrow();
  });

  it.each(['0', '500', '999999', '10s', '1.5'])('refuses %j', (value) => {
    expect(() => validateEnv({ ...base, DB_CONNECTION_TIMEOUT_MS: value })).toThrow(
      'DB_CONNECTION_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 120000',
    );
  });
});

describe('validateEnv: email provider', () => {
  const resend = { ...base, MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_123abc', MAIL_FROM: 'no-reply@bhorsha.com' };

  it('defaults to SMTP (Mailpit) and needs nothing else', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() => validateEnv({ ...base, MAIL_PROVIDER: 'smtp' })).not.toThrow();
  });

  it('accepts Resend with a key and a sender address', () => {
    expect(() => validateEnv(resend)).not.toThrow();
  });

  it('refuses an unknown provider', () => {
    expect(() => validateEnv({ ...base, MAIL_PROVIDER: 'sendgrid' })).toThrow('MAIL_PROVIDER must be smtp (Mailpit) or resend');
  });

  it.each([undefined, '', 'sk_live_123'])('refuses Resend with RESEND_API_KEY %j', (key) => {
    expect(() => validateEnv({ ...resend, RESEND_API_KEY: key })).toThrow('RESEND_API_KEY must be set');
  });

  it('refuses Resend without MAIL_FROM: the default address is on no verified domain', () => {
    expect(() => validateEnv({ ...resend, MAIL_FROM: '' })).toThrow('MAIL_FROM must be set when MAIL_PROVIDER=resend');
  });

  it.each(['Bhorsha <no-reply@bhorsha.com>', 'no-reply', 'a b@bhorsha.com'])('refuses MAIL_FROM %j', (from) => {
    expect(() => validateEnv({ ...base, MAIL_FROM: from })).toThrow('MAIL_FROM must be a bare email address');
  });
});
