/** The driver app's dev server (driver-app/, `pnpm dev`). */
export const DEFAULT_CORS_ORIGINS = ['http://localhost:3003'];

/**
 * The sites whose pages may call the API from a browser: CORS_ORIGINS, a
 * comma-separated list, or the local driver app when it is not set.
 */
export function corsOrigins(value: string | undefined): string[] {
  const origins = (value ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return origins.length > 0 ? origins : DEFAULT_CORS_ORIGINS;
}
