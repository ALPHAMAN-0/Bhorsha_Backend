/** The local dev servers: the web app (its live connection) and the driver app. */
export const DEFAULT_CORS_ORIGINS = ['http://localhost:3001', 'http://localhost:3003'];

/**
 * The sites whose pages may call the API from a browser: CORS_ORIGINS, a
 * comma-separated list, or the two local apps when it is not set.
 */
export function corsOrigins(value: string | undefined): string[] {
  const origins = (value ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return origins.length > 0 ? origins : DEFAULT_CORS_ORIGINS;
}
