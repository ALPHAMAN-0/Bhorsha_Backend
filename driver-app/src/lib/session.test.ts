import { describe, expect, it } from 'vitest';
import { clearSession, loadSession, saveSession } from './session';

function memoryStore() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    items,
  };
}

describe('session', () => {
  it('saves, loads and clears the login', () => {
    const store = memoryStore();
    const session = { token: 'jwt', userId: 5, name: 'Karim Uddin' };

    saveSession(session, store);
    expect(loadSession(store)).toEqual(session);

    clearSession(store);
    expect(loadSession(store)).toBeNull();
  });

  it('ignores broken or wrong-shaped data', () => {
    const store = memoryStore();
    store.items.set('bhorsha.driver.session', '{not json');
    expect(loadSession(store)).toBeNull();

    store.items.set('bhorsha.driver.session', JSON.stringify({ token: 'jwt' }));
    expect(loadSession(store)).toBeNull();
  });

  it('works where there is no storage (the static build)', () => {
    expect(loadSession(null)).toBeNull();
    expect(() =>
      saveSession({ token: 't', userId: 1, name: 'n' }, null),
    ).not.toThrow();
  });
});
