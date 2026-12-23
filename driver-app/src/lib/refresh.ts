import { ApiError } from './api';
import type { Session } from './session';
import type { RefreshResult } from './types';

interface RefresherOptions {
  load: () => Session | null;
  save: (session: Session) => void;
  /** POST /auth/refresh. */
  exchange: (refreshToken: string) => Promise<RefreshResult>;
  /** The login is over; the reason is the API's own message. */
  onEnded: (reason: string) => void;
  /** Runs one task at a time across the tabs of this browser. */
  lock?: <T>(task: () => Promise<T>) => Promise<T>;
}

/** The new access token, or null when the login is over. Throws when the API can't be reached. */
export type Refresh = (failedToken: string) => Promise<string | null>;

/**
 * One tab at a time, with the Web Locks API (https and localhost have it). Without it, two tabs
 * refreshing at the same moment rely on the API's 30-second grace for a repeated refresh token.
 */
export function tabLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request('bhorsha.driver.refresh', task) : task();
}

/**
 * Swaps the refresh token for a new pair. A refresh token works once, and using a spent one ends
 * the login, so all callers share one refresh, and a tab that had to wait takes the token another
 * tab has just saved instead of refreshing again.
 */
export function createRefresher({
  load,
  save,
  exchange,
  onEnded,
  lock = tabLock,
}: RefresherOptions): Refresh {
  let running: Promise<string | null> | null = null;

  async function swap(failedToken: string): Promise<string | null> {
    const session = load();
    if (!session) {
      return null; // logged out meanwhile
    }
    if (session.token !== failedToken) {
      return session.token; // already refreshed, here or in another tab
    }
    try {
      const next = await exchange(session.refreshToken);
      if (load()?.refreshToken !== session.refreshToken) {
        return null; // logged out while the API answered: don't bring the login back
      }
      save({
        ...session,
        token: next.accessToken,
        refreshToken: next.refreshToken,
      });
      return next.accessToken;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onEnded(error.message);
        return null;
      }
      throw error; // no connection or a server error: the login may still be good
    }
  }

  return (failedToken) => {
    running ??= lock(() => swap(failedToken)).finally(() => {
      running = null;
    });
    return running;
  };
}
