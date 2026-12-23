/** Path parts kept as they are: words (rides, cancel) and numeric IDs. */
const WORD = /^[a-z][a-z_-]{0,39}$/i;
const ID = /^\d{1,9}$/;
const PREFIX = '/api/v1';

/**
 * The path with every part that is not a word or a numeric ID replaced by ":x": a phone number, an
 * email or the secret of an SOS tracking link (/track/:token) in an address is not kept in a log.
 * /api/v1/rides/47/cancel stays.
 */
export function safePath(path: string): string {
  const rest = path.startsWith(`${PREFIX}/`) ? path.slice(PREFIX.length) : path;
  const kept = rest.split('/').map((part) => (part === '' || WORD.test(part) || ID.test(part) ? part : ':x'));
  return (rest === path ? '' : PREFIX) + kept.join('/');
}

/** The same for a request's address, without its query string: that can hold phone numbers and locations. */
export const safeUrl = (originalUrl: string): string => safePath(originalUrl.split('?', 1)[0]);
