import type { Store } from './session';

/**
 * Small things this phone must remember through a reload, per driver, because the API gives them
 * once: the cash to collect at a drop-off, an open route offer, a reported breakdown.
 */
function store(): Store | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

const keyOf = (name: string, driverId: number) =>
  `bhorsha.driver.${name}.${driverId}`;

export function loadKept<T>(
  name: string,
  driverId: number,
  storage: Store | null = store(),
): T | null {
  try {
    const raw = storage?.getItem(keyOf(name, driverId));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** null forgets it. */
export function saveKept<T>(
  name: string,
  driverId: number,
  value: T | null,
  storage: Store | null = store(),
): void {
  if (value === null) {
    storage?.removeItem(keyOf(name, driverId));
  } else {
    storage?.setItem(keyOf(name, driverId), JSON.stringify(value));
  }
}
