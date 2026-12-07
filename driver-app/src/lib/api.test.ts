import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, messageOf } from './api';

const BASE = 'http://api.test/api/v1';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setup(token: string | null, response: Response | Error) {
  const fetchFn = vi.fn<typeof fetch>(() =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response),
  );
  const onUnauthorized = vi.fn();
  const api = createApi({
    baseUrl: BASE,
    getToken: () => token,
    onUnauthorized,
    fetchFn,
  });
  return { api, fetchFn, onUnauthorized };
}

/** The URL, options and headers of the first request the API made. */
function firstCall(fetchFn: ReturnType<typeof setup>['fetchFn']) {
  const [url, init = {}] = fetchFn.mock.calls[0];
  return { url, init, headers: (init.headers ?? {}) as Record<string, string> };
}

describe('createApi', () => {
  it('sends the token and returns data from the envelope', async () => {
    const { api, fetchFn } = setup(
      'jwt',
      json(200, {
        success: true,
        message: 'OK',
        data: [{ rideId: 7 }],
        meta: {},
      }),
    );

    await expect(api.openRides()).resolves.toEqual([{ rideId: 7 }]);

    const { url, init, headers } = firstCall(fetchFn);
    expect(url).toBe(`${BASE}/rides/open`);
    expect(init.method).toBe('GET');
    expect(headers.Authorization).toBe('Bearer jwt');
  });

  it('sends a JSON body, e.g. the pickup PIN', async () => {
    const { api, fetchFn } = setup(
      'jwt',
      json(200, { success: true, data: {} }),
    );

    await api.pickup(10, 4, '1234');

    const { url, init, headers } = firstCall(fetchFn);
    expect(url).toBe(`${BASE}/rides/10/passengers/4/pickup`);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ pin: '1234' }));
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Idempotency-Key']).toMatch(/^[!-~]{1,255}$/);
  });

  it('accepts a ride with one Idempotency-Key per ride, so a retry is safe', async () => {
    const { api, fetchFn } = setup('jwt', json(200, { success: true, data: {} }));

    await api.accept(31);

    const { url, headers } = firstCall(fetchFn);
    expect(url).toBe(`${BASE}/rides/31/accept`);
    expect(headers['Idempotency-Key']).toBe('accept-ride-31');
  });

  it('sends no Idempotency-Key on a read', async () => {
    const { api, fetchFn } = setup('jwt', json(200, { success: true, data: [] }));

    await api.openRides();

    expect(firstCall(fetchFn).headers['Idempotency-Key']).toBeUndefined();
  });

  it('throws the API error code and message', async () => {
    const { api, onUnauthorized } = setup(
      'jwt',
      json(409, {
        success: false,
        error: { code: 'CONFLICT', message: 'Wait 2 more minute(s)' },
      }),
    );

    const error = await api.noShow(10, 4).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(messageOf(error)).toBe('Wait 2 more minute(s)');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('logs out when a logged-in call gets 401', async () => {
    const { api, onUnauthorized } = setup(
      'old-jwt',
      json(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
      }),
    );

    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it('does not log out on a wrong password (no token yet)', async () => {
    const { api, fetchFn, onUnauthorized } = setup(
      null,
      json(401, {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Invalid phone or password' },
      }),
    );

    await expect(api.login('+8801911000005', 'x')).rejects.toThrow(
      'Invalid phone or password',
    );
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(firstCall(fetchFn).headers.Authorization).toBeUndefined();
  });

  it('turns a network failure into a clear message', async () => {
    const { api } = setup('jwt', new TypeError('Failed to fetch'));

    await expect(api.me()).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK',
      message: 'Cannot reach the Bhorsha server. Check your connection.',
    });
  });
});
