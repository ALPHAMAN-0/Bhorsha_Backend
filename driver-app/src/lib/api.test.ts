import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, messageOf } from './api';

const BASE = 'http://api.test/api/v1';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
const ok = (data: unknown = {}) => json(200, { success: true, data, meta: {} });
const refused = (status: number, code: string, message: string) =>
  json(status, { success: false, error: { code, message } });

/** An API client whose server gives these answers in turn (the last one again after that). */
function setup(token: string | null, ...answers: (Response | Error)[]) {
  let turn = 0;
  const fetchFn = vi.fn<typeof fetch>(() => {
    const answer = answers[Math.min(turn++, answers.length - 1)];
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer.clone());
  });
  const refresh = vi.fn<(failed: string) => Promise<string | null>>(() =>
    Promise.resolve('new-jwt'),
  );
  const api = createApi({
    baseUrl: BASE,
    getToken: () => token,
    refresh,
    fetchFn,
  });
  return { api, fetchFn, refresh };
}

/** The URL, options and headers of a request the API client made. */
function callOf(fetchFn: ReturnType<typeof setup>['fetchFn'], index = 0) {
  const [url, init = {}] = fetchFn.mock.calls[index];
  return { url, init, headers: (init.headers ?? {}) as Record<string, string> };
}

describe('createApi', () => {
  it('sends the token and returns data from the envelope', async () => {
    const { api, fetchFn } = setup('jwt', ok([{ rideId: 7 }]));

    await expect(api.openRides()).resolves.toEqual([{ rideId: 7 }]);

    const { url, init, headers } = callOf(fetchFn);
    expect(url).toBe(`${BASE}/rides/open`);
    expect(init.method).toBe('GET');
    expect(headers.Authorization).toBe('Bearer jwt');
  });

  it('sends a JSON body, e.g. the pickup PIN', async () => {
    const { api, fetchFn } = setup('jwt', ok());

    await api.pickup(10, 4, '1234');

    const { url, init, headers } = callOf(fetchFn);
    expect(url).toBe(`${BASE}/rides/10/passengers/4/pickup`);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ pin: '1234' }));
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Idempotency-Key']).toMatch(/^[!-~]{1,255}$/);
  });

  it('sends only the location of a named place: the API refuses extra fields', async () => {
    const { api, fetchFn } = setup('jwt', ok());
    const demoPlace = { label: 'Rampura', lat: 23.7614, lng: 90.4198 };

    await api.sendLocation(demoPlace);

    const { init } = callOf(fetchFn);
    expect(init.body).toBe(JSON.stringify({ lat: 23.7614, lng: 90.4198 }));
  });

  it('sends a paper as a form and lets the browser set its Content-Type', async () => {
    const { api, fetchFn } = setup('jwt', ok());

    await api.uploadPaper('TAX_TOKEN', 3, new File(['x'], 'tax.png'));

    const { init, headers } = callOf(fetchFn);
    const form = init.body as FormData;
    expect(form.get('type')).toBe('TAX_TOKEN');
    expect(form.get('vehicle_id')).toBe('3');
    expect((form.get('file') as File).name).toBe('tax.png');
    expect(headers['Content-Type']).toBeUndefined();
  });

  it('reads a page with its total', async () => {
    const { api } = setup(
      'jwt',
      json(200, { success: true, data: [{ id: 1 }], meta: { total: 31 } }),
    );

    await expect(api.myRides(2)).resolves.toEqual({
      items: [{ id: 1 }],
      total: 31,
    });
  });

  it('throws the API error code and message', async () => {
    const { api, refresh } = setup(
      'jwt',
      refused(409, 'CONFLICT', 'Wait 2 more minute(s)'),
    );

    const error = await api.noShow(10, 4).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(messageOf(error)).toBe('Wait 2 more minute(s)');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('says which field is wrong instead of "Validation failed"', async () => {
    const { api } = setup(
      'jwt',
      json(400, {
        success: false,
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Validation failed',
          details: [
            {
              field: 'regNo',
              messages: ['regNo must look like DHAKA METRO-GA 11-2345'],
            },
          ],
        },
      }),
    );

    await expect(api.addVehicle('CAR', 'x')).rejects.toThrow(
      'Number plate must look like DHAKA METRO-GA 11-2345.',
    );
  });

  it('turns a network failure into a clear message', async () => {
    const { api } = setup('jwt', new TypeError('Failed to fetch'));

    await expect(api.me()).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK',
      message: 'Cannot reach Bhorsha. Check your connection.',
    });
  });
});

describe('an expired access token', () => {
  const expired = () => refused(401, 'UNAUTHORIZED', 'Unauthorized');

  it('is refreshed, and the call is sent once more with the same key', async () => {
    const { api, fetchFn, refresh } = setup('old-jwt', expired(), ok());

    await api.accept(31);

    expect(refresh).toHaveBeenCalledExactlyOnceWith('old-jwt');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(callOf(fetchFn, 1).headers.Authorization).toBe('Bearer new-jwt');
    expect(callOf(fetchFn, 1).headers['Idempotency-Key']).toBe(
      callOf(fetchFn, 0).headers['Idempotency-Key'],
    );
  });

  it('is refreshed only once per call: a second 401 is the answer', async () => {
    const { api, fetchFn, refresh } = setup('old-jwt', expired());

    await expect(api.me()).rejects.toMatchObject({ status: 401 });

    expect(refresh).toHaveBeenCalledOnce();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('is not retried when the login is over', async () => {
    const { api, fetchFn, refresh } = setup('old-jwt', expired());
    refresh.mockResolvedValue(null);

    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('is not what a wrong password means, even with an old login on the phone', async () => {
    const { api, fetchFn, refresh } = setup(
      'old-jwt',
      refused(401, 'UNAUTHORIZED', 'Invalid phone or password'),
    );

    await expect(api.login('+8801911000005', 'x')).rejects.toThrow(
      'Invalid phone or password',
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(callOf(fetchFn).headers.Authorization).toBeUndefined();
  });
});

describe('Idempotency-Key', () => {
  const keyOf = (fetchFn: ReturnType<typeof setup>['fetchFn'], i: number) =>
    callOf(fetchFn, i).headers['Idempotency-Key'];

  it('is not sent on a read', async () => {
    const { api, fetchFn } = setup('jwt', ok([]));
    await api.openRides();
    expect(keyOf(fetchFn, 0)).toBeUndefined();
  });

  it.each([
    ['the answer was lost', new TypeError('Failed to fetch')],
    ['the server failed', refused(502, 'BAD_GATEWAY', 'Bad gateway')],
    [
      'the first try is still running',
      refused(
        409,
        'CONFLICT',
        'A request with this Idempotency-Key is still running: wait for its answer, then retry',
      ),
    ],
  ])('stays the same on a retry when %s', async (_why, first) => {
    const { api, fetchFn } = setup('jwt', first, ok());

    await expect(api.accept(31)).rejects.toThrow();
    await api.accept(31);

    expect(keyOf(fetchFn, 1)).toBe(keyOf(fetchFn, 0));
  });

  it('is new once the API has answered: accepting again after a cancel is a new accept', async () => {
    const { api, fetchFn } = setup('jwt', ok());

    await api.accept(31);
    await api.accept(31);

    expect(keyOf(fetchFn, 1)).not.toBe(keyOf(fetchFn, 0));
  });

  it('is new for a different body, which the API would refuse under the old key', async () => {
    const { api, fetchFn } = setup('jwt', new TypeError('Failed to fetch'));

    await api.recordChange(10, 4, 20).catch(() => undefined);
    await api.recordChange(10, 4, 30).catch(() => undefined);

    expect(keyOf(fetchFn, 1)).not.toBe(keyOf(fetchFn, 0));
  });
});
