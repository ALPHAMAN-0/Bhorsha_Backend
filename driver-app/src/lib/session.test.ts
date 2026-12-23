import { describe, expect, it } from 'vitest';
import {
  clearSession,
  keepLoginNote,
  loadSession,
  saveSession,
  SESSION_KEY,
  takeLoginNote,
} from './session';
import { memoryStore } from './testing';

const session = {
  token: 'jwt',
  refreshToken: 'refresh',
  userId: 5,
  name: 'Karim Uddin',
};

describe('session', () => {
  it('saves, loads and clears the login', () => {
    const store = memoryStore();

    saveSession(session, store);
    expect(loadSession(store)).toEqual(session);

    clearSession(store);
    expect(loadSession(store)).toBeNull();
  });

  it.each([
    ['broken data', '{not json'],
    ['null', 'null'],
    [
      'a login from before refresh tokens',
      JSON.stringify({ token: 'jwt', userId: 5, name: 'Karim' }),
    ],
  ])('ignores %s', (_what, raw) => {
    const store = memoryStore();
    store.items.set(SESSION_KEY, raw);
    expect(loadSession(store)).toBeNull();
  });

  it('works where there is no storage (the static build)', () => {
    expect(loadSession(null)).toBeNull();
    expect(() => saveSession(session, null)).not.toThrow();
  });

  it('gives the note for the login page once', () => {
    const store = memoryStore();
    keepLoginNote('Logged out: the password was changed', store);

    expect(takeLoginNote(store)).toBe('Logged out: the password was changed');
    expect(takeLoginNote(store)).toBeNull();
  });
});
