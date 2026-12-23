import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { createRefresher } from './refresh';
import type { Session } from './session';
import type { RefreshResult } from './types';

const login: Session = {
  token: 'access-1',
  refreshToken: 'refresh-1',
  userId: 5,
  name: 'Karim',
};

/** One browser: storage and a lock its tabs share, and an API that hands out numbered tokens. */
function browser(session: Session | null = login) {
  const stored = { session };
  let issued = 1;
  const exchange = vi.fn<(token: string) => Promise<RefreshResult>>(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      issued += 1;
      return {
        accessToken: `access-${issued}`,
        refreshToken: `refresh-${issued}`,
      };
    },
  );
  const onEnded = vi.fn((_reason: string) => {
    stored.session = null;
  });
  let queue: Promise<unknown> = Promise.resolve();
  const lock = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };
  const openTab = () =>
    createRefresher({
      load: () => stored.session,
      save: (next) => {
        stored.session = next;
      },
      exchange,
      onEnded,
      lock,
    });
  return { stored, exchange, onEnded, openTab };
}

describe('createRefresher', () => {
  it('saves both new tokens and keeps who is logged in', async () => {
    const { stored, openTab } = browser();

    await expect(openTab()('access-1')).resolves.toBe('access-2');

    expect(stored.session).toEqual({
      token: 'access-2',
      refreshToken: 'refresh-2',
      userId: 5,
      name: 'Karim',
    });
  });

  it('sends one refresh for many calls that fail together', async () => {
    const { exchange, openTab } = browser();
    const refresh = openTab();

    const tokens = await Promise.all([
      refresh('access-1'),
      refresh('access-1'),
      refresh('access-1'),
    ]);

    expect(tokens).toEqual(['access-2', 'access-2', 'access-2']);
    expect(exchange).toHaveBeenCalledExactlyOnceWith('refresh-1');
  });

  it('sends one refresh for two tabs: the second takes the token the first saved', async () => {
    const { exchange, openTab } = browser();
    const [first, second] = [openTab(), openTab()];

    const tokens = await Promise.all([first('access-1'), second('access-1')]);

    expect(tokens).toEqual(['access-2', 'access-2']);
    expect(exchange).toHaveBeenCalledOnce();
  });

  it('refreshes again when the new token expires too', async () => {
    const { exchange, openTab } = browser();
    const refresh = openTab();

    await refresh('access-1');
    await expect(refresh('access-2')).resolves.toBe('access-3');

    expect(exchange.mock.calls).toEqual([['refresh-1'], ['refresh-2']]);
  });

  it('ends the login with the reason when the API refuses the refresh token', async () => {
    const { exchange, onEnded, openTab } = browser();
    const reason = 'Logged out: your account was logged in on another device';
    exchange.mockRejectedValue(new ApiError(401, 'UNAUTHORIZED', reason));

    await expect(openTab()('access-1')).resolves.toBeNull();
    expect(onEnded).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it('keeps the login when the API cannot be reached, and can try again', async () => {
    const { exchange, stored, onEnded, openTab } = browser();
    const refresh = openTab();
    exchange.mockRejectedValueOnce(new ApiError(0, 'NETWORK', 'No connection'));

    await expect(refresh('access-1')).rejects.toMatchObject({ status: 0 });
    expect(stored.session).toEqual(login);
    expect(onEnded).not.toHaveBeenCalled();

    await expect(refresh('access-1')).resolves.toBe('access-2');
    expect(exchange).toHaveBeenLastCalledWith('refresh-1');
  });

  it('does not bring back a login that ended while the API answered', async () => {
    const { stored, openTab } = browser();

    const pending = openTab()('access-1');
    await Promise.resolve();
    stored.session = null; // the driver logged out in another tab

    await expect(pending).resolves.toBeNull();
    expect(stored.session).toBeNull();
  });

  it('asks nothing when nobody is logged in', async () => {
    const { exchange, openTab } = browser(null);

    await expect(openTab()('access-1')).resolves.toBeNull();
    expect(exchange).not.toHaveBeenCalled();
  });
});
