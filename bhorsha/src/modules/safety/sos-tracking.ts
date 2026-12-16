import { createHash, randomBytes } from 'node:crypto';

/** How long the live-tracking link of an SOS works (R15, FR-TR-5). */
export const TRACKING_HOURS = 2;

/** The 999 shortcut (FR-TR-5): the app shows it as a call button. */
export const EMERGENCY_CALL = { number: '999', call: 'tel:999' } as const;

/** A tracking link's secret: 32 random bytes, URL-safe. Only its hash is stored. */
export const newTrackingToken = (): string => randomBytes(32).toString('base64url');

export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** A token as newTrackingToken makes it: anything else is refused before the database is asked. */
export const looksLikeToken = (token: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(token);

export const trackingUrl = (publicApiUrl: string, token: string): string =>
  `${publicApiUrl.replace(/\/+$/, '')}/api/v1/track/${token}`;

/**
 * The SMS to the emergency contact: who, the link and 999. Latin letters only, so it fits one
 * message on any phone.
 */
export function sosSmsText(firstName: string, rideId: number | null, url: string): string {
  const where = rideId === null ? '' : ` on Bhorsha ride ${rideId}`;
  return `SOS: ${firstName} needs help${where}. Live location: ${url} If in danger call 999.`;
}
