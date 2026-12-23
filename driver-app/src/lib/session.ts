/** Who is logged in on this browser. Both tokens change at every refresh. */
export interface Session {
  token: string;
  refreshToken: string;
  userId: number;
  name: string;
}

export const SESSION_KEY = 'bhorsha.driver.session';
const NOTE_KEY = 'bhorsha.driver.loginNote';

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * localStorage, so every tab shares one login: a driver has one session, and its refresh token
 * works once, so tabs with their own copies would log each other out.
 * The Capacitor build should keep the tokens in the phone's secure storage.
 */
function store(): Store | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

export function loadSession(storage: Store | null = store()): Session | null {
  const raw = storage?.getItem(SESSION_KEY);
  if (!raw) {
    return null;
  }
  try {
    const session = JSON.parse(raw) as Partial<Session> | null;
    return typeof session?.token === 'string' &&
      typeof session.refreshToken === 'string' &&
      typeof session.userId === 'number' &&
      typeof session.name === 'string'
      ? (session as Session)
      : null;
  } catch {
    return null;
  }
}

export function saveSession(
  session: Session,
  storage: Store | null = store(),
): void {
  storage?.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(storage: Store | null = store()): void {
  storage?.removeItem(SESSION_KEY);
}

/** For this tab only: what the login page tells once, e.g. why the driver was logged out. */
function tabStore(): Store | null {
  return typeof sessionStorage === 'undefined' ? null : sessionStorage;
}

export function keepLoginNote(
  note: string,
  storage: Store | null = tabStore(),
): void {
  storage?.setItem(NOTE_KEY, note);
}

export function takeLoginNote(
  storage: Store | null = tabStore(),
): string | null {
  const note = storage?.getItem(NOTE_KEY) ?? null;
  storage?.removeItem(NOTE_KEY);
  return note;
}
