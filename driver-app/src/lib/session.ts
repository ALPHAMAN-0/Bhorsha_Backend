/** Who is logged in on this tab. */
export interface Session {
  token: string;
  userId: number;
  name: string;
}

const KEY = 'bhorsha.driver.session';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * sessionStorage: the login survives a reload but ends when the tab closes.
 * The Capacitor build should keep the token in the phone's secure storage.
 */
function store(): Store | null {
  return typeof sessionStorage === 'undefined' ? null : sessionStorage;
}

export function loadSession(storage: Store | null = store()): Session | null {
  const raw = storage?.getItem(KEY);
  if (!raw) {
    return null;
  }
  try {
    const session = JSON.parse(raw) as Partial<Session>;
    return typeof session.token === 'string' &&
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
  storage?.setItem(KEY, JSON.stringify(session));
}

export function clearSession(storage: Store | null = store()): void {
  storage?.removeItem(KEY);
}
