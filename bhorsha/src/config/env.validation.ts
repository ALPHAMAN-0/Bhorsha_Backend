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

  if (errors.length > 0) {
    throw new Error(`[EnvValidationError] Environment boot validation failed:\n  - ${errors.join('\n  - ')}`);
  }

  return config;
}
