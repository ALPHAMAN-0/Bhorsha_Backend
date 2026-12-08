import { EventEmitter } from 'node:events';
import type { NextFunction, Request, Response } from 'express';
import { CLIENT_CLOSED, RequestLogMiddleware, safePath } from './request-log.middleware.js';
import type { RequestLogEntry, RequestLogsService } from './request-logs.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface FakeRes extends EventEmitter {
  statusCode: number;
  writableFinished: boolean;
  headers: Record<string, string>;
  setHeader(name: string, value: string): void;
  json(body: unknown): FakeRes;
}

function fakeRes(): FakeRes {
  const res = new EventEmitter() as FakeRes;
  res.statusCode = 200;
  res.writableFinished = false;
  res.headers = {};
  res.setHeader = (name, value) => {
    res.headers[name] = value;
  };
  res.json = () => res;
  return res;
}

function fakeReq(fields: Record<string, unknown> = {}): Request & Record<string, unknown> {
  const headers: Record<string, string> = { 'user-agent': 'Bhorsha/1.0 (Android 14)' };
  return {
    method: 'POST',
    originalUrl: '/api/v1/rides/47/cancel?phone=01711000000',
    body: {},
    ip: '203.0.113.9',
    get: (name: string) => headers[name.toLowerCase()],
    ...fields,
  } as unknown as Request & Record<string, unknown>;
}

/**
 * Runs one request through the middleware the way Express and Nest do: the middleware first,
 * then routing (req.route), the guard (req.user) and the handler or filter (res.json).
 */
function run(
  req: Request & Record<string, unknown>,
  after: { route?: string; user?: { id: number }; status?: number; answer?: unknown; finish?: boolean } = {},
) {
  const record = vi.fn<(entry: RequestLogEntry) => void>();
  const res = fakeRes();
  const next = vi.fn();
  new RequestLogMiddleware({ record } as unknown as RequestLogsService).use(
    req,
    res as unknown as Response,
    next as unknown as NextFunction,
  );
  if (after.route !== undefined) {
    req.route = { path: after.route };
  }
  if (after.user !== undefined) {
    req.user = after.user;
  }
  res.statusCode = after.status ?? 200;
  if (after.answer !== undefined) {
    res.json(after.answer);
  }
  if (after.finish !== false) {
    res.writableFinished = true;
    res.emit('finish');
  }
  res.emit('close');
  return { record, res, next, entry: record.mock.calls[0]?.[0] };
}

describe('RequestLogMiddleware', () => {
  it('gives the request an ID, sends it back as X-Request-Id and calls next', () => {
    const req = fakeReq();
    const { res, next, entry } = run(req, { route: '/api/v1/rides/:id/cancel', user: { id: 3 } });
    expect(req.requestId).toMatch(UUID);
    expect(res.headers['X-Request-Id']).toBe(req.requestId);
    expect(next).toHaveBeenCalledOnce();
    expect(entry?.requestId).toBe(req.requestId);
  });

  it('reuses the ID LoggerMiddleware gave and still saves the row under it', () => {
    const req = fakeReq({ requestId: '1b560729-d131-44e0-9533-d167af2c585a' });
    const { res, next, entry } = run(req, { route: '/api/v1/rides/:id/cancel', user: { id: 3 } });
    expect(req.requestId).toBe('1b560729-d131-44e0-9533-d167af2c585a');
    expect(res.headers['X-Request-Id']).toBeUndefined(); // LoggerMiddleware already sent it
    expect(next).toHaveBeenCalledOnce();
    expect(entry?.requestId).toBe('1b560729-d131-44e0-9533-d167af2c585a');
  });

  it('saves a request only once, even if the middleware runs twice', () => {
    const req = fakeReq();
    const record = vi.fn<(entry: RequestLogEntry) => void>();
    const res = fakeRes();
    const middleware = new RequestLogMiddleware({ record } as unknown as RequestLogsService);
    middleware.use(req, res as unknown as Response, vi.fn() as unknown as NextFunction);
    middleware.use(req, res as unknown as Response, vi.fn() as unknown as NextFunction);
    res.writableFinished = true;
    res.emit('finish');
    res.emit('close');
    expect(record).toHaveBeenCalledOnce();
  });

  it('saves who, what, which ride, the status and the time, once', () => {
    const { record, entry } = run(fakeReq(), {
      route: '/api/v1/rides/:id/cancel',
      user: { id: 3 },
      answer: { success: true, data: { id: 47 } },
    });
    expect(record).toHaveBeenCalledOnce(); // finish and close both fired
    expect(entry).toMatchObject({
      userId: 3,
      method: 'POST',
      route: '/api/v1/rides/:id/cancel',
      path: '/api/v1/rides/47/cancel',
      rideId: 47,
      status: 200,
      errorCode: null,
      errorMessage: null,
      ipAddress: '203.0.113.9',
      userAgent: 'Bhorsha/1.0 (Android 14)',
    });
    expect(entry?.createdAt).toBeInstanceOf(Date);
    expect(entry?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('never keeps the query string, the body or the answer', () => {
    const { entry } = run(fakeReq({ body: { pin: '4821', password: 'secret' } }), {
      route: '/api/v1/rides/:id/cancel',
      user: { id: 3 },
      answer: { success: true, data: { pickup_pin: '4821', id: 47 } },
    });
    const saved = JSON.stringify(entry);
    expect(saved).not.toContain('01711000000');
    expect(saved).not.toContain('4821');
    expect(saved).not.toContain('secret');
  });

  it('keeps the error code and message the client was shown', () => {
    const { entry } = run(fakeReq({ originalUrl: '/api/v1/cases', body: { rideId: 47 } }), {
      route: '/api/v1/cases',
      user: { id: 3 },
      status: 400,
      answer: { success: false, error: { code: 'BAD_REQUEST', message: 'Overcharge needs amountClaimedTk' } },
    });
    expect(entry).toMatchObject({
      status: 400,
      errorCode: 'BAD_REQUEST',
      errorMessage: 'Overcharge needs amountClaimedTk',
      rideId: null, // the API refused the body, so its ride is not trusted
    });
  });

  it("ties a ride only to a logged-in user's request, so nobody can add rows to someone's ride", () => {
    const stranger = run(fakeReq(), { route: '/api/v1/rides/:id/cancel', status: 401 });
    expect(stranger.entry).toMatchObject({ userId: null, rideId: null, status: 401 });
    const forgedBody = run(fakeReq({ originalUrl: '/api/v1/strikes', body: { ride_id: 47 } }), {
      route: '/api/v1/strikes',
      status: 401,
    });
    expect(forgedBody.entry?.rideId).toBeNull();
    // A known user's failed attempt on the ride is real activity, and says who it was.
    const refused = run(fakeReq(), { route: '/api/v1/rides/:id/cancel', user: { id: 9 }, status: 403 });
    expect(refused.entry).toMatchObject({ userId: 9, rideId: 47, status: 403 });
  });

  it('does not save the location updates that succeeded, only the failed ones', () => {
    const location = { method: 'PUT', originalUrl: '/api/v1/drivers/me/location' };
    const sent = run(fakeReq(location), { route: '/api/v1/drivers/me/location', user: { id: 5 } });
    expect(sent.record).not.toHaveBeenCalled();
    const failed = run(fakeReq(location), { route: '/api/v1/drivers/me/location', user: { id: 5 }, status: 400 });
    expect(failed.entry).toMatchObject({ userId: 5, status: 400 });
  });

  it('keeps words and numeric IDs of the path, and masks what could be a value someone typed', () => {
    expect(safePath('/api/v1/rides/47/passengers/3/pickup')).toBe('/api/v1/rides/47/passengers/3/pickup');
    expect(safePath('/api/v1/join-requests/9/accept')).toBe('/api/v1/join-requests/9/accept');
    expect(safePath('/api/v1/users/01711000000')).toBe('/api/v1/users/:x');
    expect(safePath('/api/v1/users/%2B8801711000000/profile')).toBe('/api/v1/users/:x/profile');
    expect(safePath('/api/v1/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjN9.c2ln')).toBe('/api/v1/:x');
    expect(safePath('/api/v1/find/nusrat@example.com')).toBe('/api/v1/find/:x');
    const { entry } = run(fakeReq({ method: 'GET', originalUrl: '/api/v1/users/01711000000?x=1' }), {
      route: '*path',
      status: 404,
    });
    expect(entry?.path).toBe('/api/v1/users/:x');
  });

  it('masks the address in the message of a 404 the same way as the path', () => {
    const { entry } = run(fakeReq({ method: 'GET', originalUrl: '/api/v1/users/01711000000?x=1' }), {
      route: '*path',
      status: 404,
      answer: {
        success: false,
        error: { code: 'NOT_FOUND', message: 'Cannot GET /api/v1/users/01711000000?x=1' },
      },
    });
    expect(entry?.errorMessage).toBe('Cannot GET /api/v1/users/:x');
  });

  it('drops what the database would refuse: NUL characters and IPv6 zones', () => {
    const { entry } = run(fakeReq({ ip: 'fe80::1%eth0' }), {
      route: '/api/v1/rides/:id/cancel',
      user: { id: 3 },
      status: 400,
      answer: { success: false, error: { code: 'BAD_REQUEST', message: 'Unknown field \u0000pin' } },
    });
    expect(entry?.errorMessage).toBe('Unknown field pin');
    expect(entry?.ipAddress).toBe('fe80::1');
  });

  it('finds the ride in the body (ride_id), the answer (ride_id) or a new booking (id)', () => {
    const rating = run(fakeReq({ originalUrl: '/api/v1/ratings', body: { ride_id: 12 } }), {
      route: '/api/v1/ratings',
      user: { id: 3 },
    });
    expect(rating.entry?.rideId).toBe(12);
    const accepted = run(fakeReq({ originalUrl: '/api/v1/join-requests/9/accept' }), {
      route: '/api/v1/join-requests/:id/accept',
      user: { id: 5 },
      answer: { success: true, data: { id: 9, ride_id: 31 } },
    });
    expect(accepted.entry?.rideId).toBe(31);
    const booking = run(fakeReq({ originalUrl: '/api/v1/rides' }), {
      route: '/api/v1/rides',
      user: { id: 3 },
      status: 201,
      answer: { success: true, data: { id: 48, status: 'REQUESTED' } },
    });
    expect(booking.entry?.rideId).toBe(48);
    const vehicle = run(fakeReq({ originalUrl: '/api/v1/vehicles' }), {
      route: '/api/v1/vehicles',
      user: { id: 5 },
      status: 201,
      answer: { success: true, data: { id: 7 } },
    });
    expect(vehicle.entry?.rideId).toBeNull(); // an id, but not a ride's
  });

  it('names the user of a login from its answer, as there is no token yet', () => {
    const { entry } = run(fakeReq({ originalUrl: '/api/v1/auth/login', body: { phone: '+8801711000000', password: 'x' } }), {
      route: '/api/v1/auth/login',
      answer: { success: true, data: { user: { id: 4 }, accessToken: 'jwt' } },
    });
    expect(entry?.userId).toBe(4);
    expect(JSON.stringify(entry)).not.toContain('jwt');
  });

  it('saves an unknown address with no route, and without the query its 404 message repeats', () => {
    const { entry } = run(fakeReq({ method: 'GET', originalUrl: '/api/v1/nowhere?phone=01711000000&x=1' }), {
      route: '*path', // Nest's catch-all
      status: 404,
      answer: {
        success: false,
        error: { code: 'NOT_FOUND', message: 'Cannot GET /api/v1/nowhere?phone=01711000000&x=1' },
      },
    });
    expect(entry).toMatchObject({
      userId: null,
      route: null,
      path: '/api/v1/nowhere',
      rideId: null,
      status: 404,
      errorCode: 'NOT_FOUND',
      errorMessage: 'Cannot GET /api/v1/nowhere',
    });
  });

  it('keeps question marks that are not a query', () => {
    const { entry } = run(fakeReq(), {
      route: '/api/v1/rides/:id/cancel',
      status: 409,
      answer: { success: false, error: { code: 'CONFLICT', message: 'Already cancelled? Book again.' } },
    });
    expect(entry?.errorMessage).toBe('Already cancelled? Book again.');
  });

  it('saves a request refused before login, with no user', () => {
    const { entry } = run(fakeReq({ method: 'GET', originalUrl: '/api/v1/cases' }), {
      route: '/api/v1/cases',
      status: 401,
      answer: { success: false, error: { code: 'UNAUTHORIZED', message: 'Missing or invalid access token' } },
    });
    expect(entry).toMatchObject({ userId: null, route: '/api/v1/cases', status: 401, errorCode: 'UNAUTHORIZED' });
  });

  it('saves 499 when the client goes away before the answer', () => {
    const { entry } = run(fakeReq(), { route: '/api/v1/rides/:id/cancel', user: { id: 3 }, finish: false });
    expect(entry?.status).toBe(CLIENT_CLOSED);
  });

  it('skips the health check, but still gives it an ID', () => {
    const req = fakeReq({ method: 'GET', originalUrl: '/api/v1' });
    const { record, res } = run(req, { route: '/api/v1' });
    expect(record).not.toHaveBeenCalled();
    expect(res.headers['X-Request-Id']).toMatch(UUID);
  });

  it('cuts long values and drops ones the table would refuse', () => {
    const { entry } = run(fakeReq({ ip: 'not-an-ip', originalUrl: `/api/v1/rides/99999999999/cancel` }), {
      route: '/api/v1/rides/:id/cancel',
      user: { id: 3 },
      status: 409,
      answer: { success: false, error: { code: 'CONFLICT', message: 'x'.repeat(1000) } },
    });
    expect(entry?.ipAddress).toBeNull();
    expect(entry?.rideId).toBeNull(); // above the integer column
    expect(entry?.errorMessage).toHaveLength(300);
  });

  it('never lets a failing log break the request', () => {
    const res = fakeRes();
    const next = vi.fn();
    const broken = {
      record: () => {
        throw new Error('database down');
      },
    } as unknown as RequestLogsService;
    new RequestLogMiddleware(broken).use(fakeReq(), res as unknown as Response, next as unknown as NextFunction);
    res.writableFinished = true;
    expect(() => res.emit('finish')).not.toThrow();
    expect(next).toHaveBeenCalledOnce();
  });
});
