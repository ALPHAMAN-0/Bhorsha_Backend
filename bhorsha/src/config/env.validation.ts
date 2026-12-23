import { isPeakHours } from '../modules/pricing/peak-hours.js';

export function validateEnv(config: Record<string, unknown>) {
  const errors: string[] = [];

  const port = Number(config.PORT || 3000);
  if (isNaN(port) || port <= 0 || port > 65535) {
    errors.push('PORT must be a valid port number between 1 and 65535');
  }

  if (!config.DB_HOST) {
    errors.push('DB_HOST is required');
  }

  const dbPort = Number(config.DB_PORT || 5432);
  if (isNaN(dbPort) || dbPort <= 0 || dbPort > 65535) {
    errors.push('DB_PORT must be a valid port number between 1 and 65535');
  }

  if (!config.DB_USER) {
    errors.push('DB_USER is required');
  }

  if (!config.DB_NAME) {
    errors.push('DB_NAME is required');
  }

  const dbTimeout = config.DB_CONNECTION_TIMEOUT_MS;
  if (dbTimeout !== undefined) {
    if (!(typeof dbTimeout === 'string' && /^\d{1,6}$/.test(dbTimeout) && Number(dbTimeout) >= 1000 && Number(dbTimeout) <= 120000)) {
      errors.push('DB_CONNECTION_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 120000');
    }
  }

  if (config.DB_SSL && config.DB_SSL !== 'true' && config.DB_SSL !== 'false') {
    errors.push('DB_SSL must be true or false');
  }

  if (config.DRIVER_OFFLINE_AFTER_SECONDS !== undefined) {
    const seconds = Number(config.DRIVER_OFFLINE_AFTER_SECONDS);
    if (!Number.isInteger(seconds) || seconds < 30) {
      errors.push('DRIVER_OFFLINE_AFTER_SECONDS must be a whole number of seconds, at least 30');
    }
  }

  const retention = config.REQUEST_LOG_RETENTION_DAYS;
  if (retention !== undefined && retention !== '' && !(typeof retention === 'string' && /^\d{1,4}$/.test(retention))) {
    errors.push('REQUEST_LOG_RETENTION_DAYS must be a whole number of days (0 keeps every request log)');
  }

  const proxies = config.TRUST_PROXY;
  if (proxies !== undefined && proxies !== '' && !(typeof proxies === 'string' && /^\d$/.test(proxies))) {
    errors.push('TRUST_PROXY must be the number of proxies in front of the API, 0 to 9 (0: none)');
  }

  // Anyone who knows it can pretend to be any address, so a short one is refused.
  const gateway = config.WEB_GATEWAY_SECRET;
  if (gateway !== undefined && gateway !== '' && !(typeof gateway === 'string' && gateway.length >= 32)) {
    errors.push('WEB_GATEWAY_SECRET must have at least 32 characters, e.g. from: openssl rand -hex 32');
  }

  // --- Money (S3, README §14): commission, the dues limit and change kept as ride credit ---
  const set = (key: string) => config[key] !== undefined && config[key] !== '';
  const tk = (value: unknown) => typeof value === 'string' && /^\d{1,7}(\.\d{1,2})?$/.test(value);
  const bps = config.COMMISSION_BPS;
  if (set('COMMISSION_BPS') && !(typeof bps === 'string' && /^\d{1,5}$/.test(bps) && Number(bps) <= 10000)) {
    errors.push('COMMISSION_BPS must be a whole number of basis points from 0 to 10000 (1500 = 15%)');
  }
  if (set('DRIVER_DUES_LIMIT_TK') && !tk(config.DRIVER_DUES_LIMIT_TK)) {
    errors.push('DRIVER_DUES_LIMIT_TK must be an amount in Tk, e.g. 2000');
  }
  if (set('MAX_CHANGE_TK') && !(tk(config.MAX_CHANGE_TK) && Number(config.MAX_CHANGE_TK) > 0)) {
    errors.push('MAX_CHANGE_TK must be an amount in Tk above 0, e.g. 1000');
  }
  if (set('CHANGE_AS_CREDIT') && config.CHANGE_AS_CREDIT !== 'true' && config.CHANGE_AS_CREDIT !== 'false') {
    errors.push('CHANGE_AS_CREDIT must be true or false');
  }

  // --- Flood (S12, README §15): the corridor around confirmed deep water and the default report lifetime ---
  const numberIn = (key: string, min: number, max: number) => {
    const value = config[key];
    if (set(key) && !(typeof value === 'string' && /^\d{1,5}(\.\d{1,2})?$/.test(value) && Number(value) >= min && Number(value) <= max)) {
      errors.push(`${key} must be a number from ${min} to ${max}`);
    }
  };
  numberIn('FLOOD_CORRIDOR_METERS', 0, 5000);
  numberIn('DEEP_WATER_DEFAULT_HOURS', 0.25, 48);

  // --- Cancellation fee (S13, README §11): the free window, the ETA rule and the fee ---
  const whole = (key: string, min: number, max: number) => {
    const value = config[key];
    if (set(key) && !(typeof value === 'string' && /^\d{1,6}$/.test(value) && Number(value) >= min && Number(value) <= max)) {
      errors.push(`${key} must be a whole number from ${min} to ${max}`);
    }
  };
  whole('CANCEL_FREE_WINDOW_SECONDS', 0, 3600);
  whole('CANCEL_ETA_GROWTH_SECONDS', 30, 3600);
  whole('PICKUP_ETA_SPEED_KMH', 1, 120);
  for (const key of ['CANCELLATION_FEE_TK', 'CANCELLATION_FEE_TK_BIKE', 'CANCELLATION_FEE_TK_CAR', 'CANCELLATION_FEE_TK_CNG']) {
    if (set(key) && !tk(config[key])) {
      errors.push(`${key} must be an amount in Tk, e.g. 30 (0 means no fee)`);
    }
  }
  // --- Pricing (S11, README §13): traffic time and surge ---
  const decimal = (value: unknown) => typeof value === 'string' && /^\d{1,3}(\.\d{1,2})?$/.test(value);
  for (const key of ['TRAVEL_SPEED_KMH_BIKE', 'TRAVEL_SPEED_KMH_CAR', 'TRAVEL_SPEED_KMH_CNG']) {
    if (set(key) && !(decimal(config[key]) && Number(config[key]) >= 5 && Number(config[key]) <= 120)) {
      errors.push(`${key} must be a speed in km/h from 5 to 120, e.g. 30`);
    }
  }
  if (set('TRAFFIC_PEAK_FACTOR') && !(decimal(config.TRAFFIC_PEAK_FACTOR) && Number(config.TRAFFIC_PEAK_FACTOR) >= 1 && Number(config.TRAFFIC_PEAK_FACTOR) <= 5)) {
    errors.push('TRAFFIC_PEAK_FACTOR must be a number from 1 to 5, e.g. 1.6 (1 means no peak slowdown)');
  }
  if (set('TRAFFIC_PEAK_HOURS') && !isPeakHours(config.TRAFFIC_PEAK_HOURS)) {
    errors.push('TRAFFIC_PEAK_HOURS must be Dhaka hour ranges like 7-10,17-21 (start 0-23, end 1-24, start before end)');
  }
  if (set('SURGE_ENABLED') && config.SURGE_ENABLED !== 'true' && config.SURGE_ENABLED !== 'false') {
    errors.push('SURGE_ENABLED must be true or false');
  }
  if (set('SURGE_STEP') && !(decimal(config.SURGE_STEP) && Number(config.SURGE_STEP) > 0 && Number(config.SURGE_STEP) <= 1)) {
    errors.push('SURGE_STEP must be above 0 and at most 1, e.g. 0.25 (the surge added for each open request above one per driver)');
  }

  // --- Payments (S8, README §14): bKash, or the fake provider for development and tests ---
  const httpUrl = (value: unknown) => {
    try {
      return typeof value === 'string' && ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  };
  const production = config.NODE_ENV === 'production';
  const provider = config.PAYMENT_PROVIDER;
  if (set('PAYMENT_PROVIDER') && provider !== 'fake' && provider !== 'bkash') {
    errors.push('PAYMENT_PROVIDER must be fake or bkash');
  }
  if (set('ALLOW_FAKE_PAYMENTS') && config.ALLOW_FAKE_PAYMENTS !== 'true' && config.ALLOW_FAKE_PAYMENTS !== 'false') {
    errors.push('ALLOW_FAKE_PAYMENTS must be true or false');
  }
  // The fake provider marks fares paid with no money moving: production needs bKash, or an
  // explicit opt-in for a demo where nobody really pays.
  if (production && provider !== 'bkash' && config.ALLOW_FAKE_PAYMENTS !== 'true') {
    errors.push('PAYMENT_PROVIDER must be bkash in production (or set ALLOW_FAKE_PAYMENTS=true for a demo where nobody really pays)');
  }
  for (const key of ['PAYMENT_RETURN_URL', 'DRIVER_PAYMENT_RETURN_URL', 'PUBLIC_API_URL']) {
    if (set(key) && !httpUrl(config[key])) {
      errors.push(`${key} must be an http(s) URL`);
    }
  }
  // In production the provider sends the payer (and the payment id) back over https only.
  if (production && !(set('PAYMENT_RETURN_URL') && String(config.PAYMENT_RETURN_URL).startsWith('https://'))) {
    errors.push('PAYMENT_RETURN_URL must be set to an https URL in production (the app page bKash sends the payer back to)');
  }
  if (production && set('DRIVER_PAYMENT_RETURN_URL') && !String(config.DRIVER_PAYMENT_RETURN_URL).startsWith('https://')) {
    errors.push('DRIVER_PAYMENT_RETURN_URL must be an https URL in production (the driver app page bKash sends a driver back to)');
  }
  if (production && !(set('PUBLIC_API_URL') && String(config.PUBLIC_API_URL).startsWith('https://'))) {
    errors.push("PUBLIC_API_URL must be set to an https URL in production (this API's address: the tracking link of an SOS is built from it)");
  }
  const wholeIn = (key: string, min: number, max: number, what: string) => {
    const value = config[key];
    if (set(key) && !(typeof value === 'string' && /^\d{1,6}$/.test(value) && Number(value) >= min && Number(value) <= max)) {
      errors.push(`${key} must be ${what} from ${min} to ${max}`);
    }
  };
  const expire = config.PAYMENT_EXPIRE_MINUTES;
  if (set('PAYMENT_EXPIRE_MINUTES') && !(typeof expire === 'string' && /^\d{1,3}$/.test(expire) && Number(expire) >= 5 && Number(expire) <= 120)) {
    errors.push('PAYMENT_EXPIRE_MINUTES must be a whole number of minutes from 5 to 120');
  }
  wholeIn('RECONCILE_CATCHUP_DAYS', 1, 60, 'a whole number of days');
  wholeIn('REFUND_STUCK_AFTER_HOURS', 1, 720, 'a whole number of hours');
  if (provider === 'bkash') {
    for (const key of ['BKASH_APP_KEY', 'BKASH_APP_SECRET', 'BKASH_USERNAME', 'BKASH_PASSWORD']) {
      if (!set(key)) {
        errors.push(`${key} is required when PAYMENT_PROVIDER=bkash`);
      }
    }
    // The credentials go to this host: only bKash's own (sandbox or live) is accepted.
    const bkashHost = httpUrl(config.BKASH_BASE_URL) ? new URL(String(config.BKASH_BASE_URL)) : null;
    if (!(bkashHost && bkashHost.protocol === 'https:' && bkashHost.hostname.endsWith('.bka.sh'))) {
      errors.push(
        'BKASH_BASE_URL must be the https URL of the bKash tokenized API on a bka.sh host, e.g. https://tokenized.sandbox.bka.sh/v1.2.0-beta',
      );
    }
  }

  // --- Secrets and the client address in production (S5, README §18) ---
  if (production) {
    const secret = config.JWT_ACCESS_SECRET;
    if (typeof secret !== 'string' || secret.length < 32 || secret === 'change-me-to-a-long-random-string') {
      errors.push(
        'JWT_ACCESS_SECRET must be a random string of at least 32 characters in production (it signs access tokens and keys the phone codes)',
      );
    }
    const rounds = config.BCRYPT_ROUNDS;
    if (set('BCRYPT_ROUNDS') && !(typeof rounds === 'string' && /^\d{2}$/.test(rounds) && Number(rounds) >= 12)) {
      errors.push('BCRYPT_ROUNDS must be at least 12 in production (README §18: bcrypt with cost 12)');
    }
    if (!set('TRUST_PROXY')) {
      errors.push(
        'TRUST_PROXY must be set in production: the number of proxies in front of the API (on Render, see doc/DEPLOY.md "Client IP addresses"), or 0 when clients connect directly. The per-network login and code limits read the client address through it',
      );
    }
  }

  // --- Logins and phone codes (S5, README §18) ---
  wholeIn('JWT_REFRESH_TTL_DAYS', 1, 365, 'a whole number of days');
  wholeIn('LOGIN_FAILURES_PER_PHONE', 3, 20, 'a whole number');
  wholeIn('LOGIN_FAILURES_PER_IP', 5, 100_000, 'a whole number');
  wholeIn('OTP_SENDS_PER_PHONE_HOUR', 1, 20, 'a whole number');
  wholeIn('OTP_SENDS_PER_IP_HOUR', 1, 100_000, 'a whole number');
  // Empty means the default, as in smsProviderFrom.
  const smsProvider = set('SMS_PROVIDER') ? config.SMS_PROVIDER : 'console';
  if (smsProvider !== 'console') {
    errors.push('SMS_PROVIDER must be console (the only SMS provider so far)');
  }
  if (set('ALLOW_CONSOLE_SMS') && config.ALLOW_CONSOLE_SMS !== 'true' && config.ALLOW_CONSOLE_SMS !== 'false') {
    errors.push('ALLOW_CONSOLE_SMS must be true or false');
  }
  // The console provider writes sign-up and password codes to the log.
  if (production && smsProvider === 'console' && config.ALLOW_CONSOLE_SMS !== 'true') {
    errors.push(
      'The console SMS provider writes sign-up codes to the log: in production set ALLOW_CONSOLE_SMS=true (a demo only) until an SMS gateway is added',
    );
  }

  // --- Email (welcome, receipts, SOS): SMTP for Mailpit, or Resend's HTTP API ---
  const mailProvider = set('MAIL_PROVIDER') ? config.MAIL_PROVIDER : 'smtp';
  if (mailProvider !== 'smtp' && mailProvider !== 'resend') {
    errors.push('MAIL_PROVIDER must be smtp (Mailpit) or resend');
  }
  if (mailProvider === 'resend') {
    if (!set('RESEND_API_KEY') || !String(config.RESEND_API_KEY).startsWith('re_')) {
      errors.push('RESEND_API_KEY must be set to a Resend API key (it starts with re_) when MAIL_PROVIDER=resend');
    }
    // Resend sends only from a domain verified in its dashboard, so the built-in default won't do.
    if (!set('MAIL_FROM')) {
      errors.push('MAIL_FROM must be set when MAIL_PROVIDER=resend: an address on a domain verified in Resend');
    }
  }
  if (set('MAIL_FROM') && !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(String(config.MAIL_FROM))) {
    errors.push('MAIL_FROM must be a bare email address, e.g. no-reply@bhorsha.com (no name, no angle brackets)');
  }

  // --- Live tracking (S9, README §10): Redis is optional, memory is used without it ---
  const redisUrl = config.REDIS_URL;
  if (set('REDIS_URL')) {
    let redisProtocol: string | null = null;
    try {
      redisProtocol = typeof redisUrl === 'string' ? new URL(redisUrl).protocol : null;
    } catch {
      redisProtocol = null;
    }
    if (redisProtocol !== 'redis:' && redisProtocol !== 'rediss:') {
      errors.push('REDIS_URL must be a redis:// or rediss:// URL (leave it empty to keep live locations in memory)');
    } else if (production && redisProtocol !== 'rediss:') {
      // Locations, socket tickets and room events cross the network: never in clear text in production.
      errors.push('REDIS_URL must be a rediss:// (TLS) URL in production: a hosted Redis such as Upstash gives one');
    }
  }
  wholeIn('REALTIME_STALE_SECONDS', 5, 600, 'a whole number of seconds');
  wholeIn('BREADCRUMB_RETENTION_DAYS', 1, 3650, 'a whole number of days');

  // --- Browser origins (CORS): production never falls back to the local driver app ---
  const origins = String(config.CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  if (production && origins.length === 0) {
    errors.push(
      'CORS_ORIGINS must be set in production: the https origins of the web apps that call the API, separated by commas (there is no localhost fallback)',
    );
  } else if (
    origins.some((origin) => {
      try {
        return new URL(origin).host === '' && !origin.startsWith('capacitor://');
      } catch {
        return true;
      }
    })
  ) {
    // Capacitor apps send capacitor://localhost; every other origin is an http(s) one.
    errors.push('CORS_ORIGINS must be a comma-separated list of origins with a scheme, e.g. https://app.bhorsha.com');
  }

  // --- Dispatch (S10, README §11): offers to nearby drivers, one by one and then a wave ---
  if (set('DISPATCH_ENABLED') && config.DISPATCH_ENABLED !== 'true' && config.DISPATCH_ENABLED !== 'false') {
    errors.push('DISPATCH_ENABLED must be true or false (false: drivers pick up open rides themselves)');
  }
  wholeIn('DISPATCH_OFFER_SECONDS', 3, 120, 'a whole number of seconds');
  // --- Shared matching (R10, README §12): a Share booking first tries a ride already under way ---
  if (set('SHARED_MATCHING_ENABLED') && config.SHARED_MATCHING_ENABLED !== 'true' && config.SHARED_MATCHING_ENABLED !== 'false') {
    errors.push('SHARED_MATCHING_ENABLED must be true or false (false: a Share booking only goes to dispatch)');
  }
  // --- Breakdown handover (R13, README §11): a ride nobody takes over ends after 10 minutes ---
  if (set('HANDOVER_TIMEOUT_ENABLED') && config.HANDOVER_TIMEOUT_ENABLED !== 'true' && config.HANDOVER_TIMEOUT_ENABLED !== 'false') {
    errors.push('HANDOVER_TIMEOUT_ENABLED must be true or false (false: a broken-down ride waits until someone takes it)');
  }
  // --- Women-only sharing (R16, FR-SH-9): off until the team's policy review ---
  if (set('WOMEN_ONLY_SHARING_ENABLED') && config.WOMEN_ONLY_SHARING_ENABLED !== 'true' && config.WOMEN_ONLY_SHARING_ENABLED !== 'false') {
    errors.push('WOMEN_ONLY_SHARING_ENABLED must be true or false');
  }
  wholeIn('DISPATCH_SEQUENTIAL_OFFERS', 1, 10, 'a whole number');
  wholeIn('DISPATCH_WAVE_SIZE', 1, 10, 'a whole number');
  wholeIn('DISPATCH_RADIUS_KM', 1, 30, 'a whole number of kilometres');
  wholeIn('DISPATCH_WIDE_RADIUS_KM', 1, 50, 'a whole number of kilometres');
  if (
    set('DISPATCH_RADIUS_KM') &&
    set('DISPATCH_WIDE_RADIUS_KM') &&
    Number(config.DISPATCH_WIDE_RADIUS_KM) < Number(config.DISPATCH_RADIUS_KM)
  ) {
    errors.push('DISPATCH_WIDE_RADIUS_KM must not be smaller than DISPATCH_RADIUS_KM');
  }

  if (errors.length > 0) {
    throw new Error(`[EnvValidationError] Environment boot validation failed:\n  - ${errors.join('\n  - ')}`);
  }

  return config;
}
