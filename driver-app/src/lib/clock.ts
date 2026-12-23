/**
 * The server's clock, as this phone can tell it. A phone's own time may be minutes off, which
 * would end a 12-second countdown at once, so countdowns to a server time use this.
 */
export function createServerClock(phoneNow: () => number = Date.now) {
  let offset = 0;
  return {
    /** serverTime: a time the server took just now (the answer to a location update has one). */
    sync(serverTime: string | null | undefined): void {
      const at = serverTime ? Date.parse(serverTime) : Number.NaN;
      if (Number.isFinite(at)) {
        offset = at - phoneNow();
      }
    },
    now: (): number => phoneNow() + offset,
  };
}

export const serverClock = createServerClock();

/** Whole seconds until a time, never below 0. */
export function secondsUntil(at: string | number, now: number): number {
  const ms = typeof at === 'number' ? at : Date.parse(at);
  return Math.max(0, Math.ceil((ms - now) / 1000));
}

/** 2:05 for 125 seconds. */
export function formatWait(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}
