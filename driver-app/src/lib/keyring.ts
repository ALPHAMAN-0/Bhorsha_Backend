/** A key kept longer than this belongs to an action the driver has given up on. */
const KEEP_MS = 2 * 60_000;

/** A new Idempotency-Key: crypto.randomUUID where the platform has it (https and localhost do). */
export function newIdempotencyKey(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * One Idempotency-Key per action until the API answers it. A second tap, or a retry after the
 * answer was lost, sends the same key, so the API doesn't act twice. Once answered, the same
 * action gets a new key: accepting a ride again after cancelling it is a new accept.
 */
export function createKeyring(now: () => number = Date.now) {
  const open = new Map<string, { key: string; at: number }>();
  return {
    keyFor(action: string): string {
      const kept = open.get(action);
      if (kept && now() - kept.at < KEEP_MS) {
        return kept.key;
      }
      const key = newIdempotencyKey();
      open.set(action, { key, at: now() });
      return key;
    },
    answered(action: string): void {
      open.delete(action);
    },
  };
}
