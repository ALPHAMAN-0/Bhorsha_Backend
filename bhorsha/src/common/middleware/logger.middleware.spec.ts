import { Logger } from '@nestjs/common';
import type { Response } from 'express';
import { EventEmitter } from 'node:events';
import type { AuthenticatedRequest } from '../guards/auth-user.js';
import { LoggerMiddleware } from './logger.middleware.js';

function run(fields: Partial<AuthenticatedRequest> = {}) {
  const request = {
    method: 'GET',
    originalUrl: '/api/v1/vehicles/my',
    ...fields,
  } as AuthenticatedRequest;
  const response = Object.assign(new EventEmitter(), {
    statusCode: 200,
    writableFinished: false,
    setHeader: vi.fn(),
  });
  const next = vi.fn();
  new LoggerMiddleware().use(request, response as unknown as Response, next);
  /** What Express does once the whole answer is sent. */
  const finish = (status: number) => {
    response.statusCode = status;
    response.writableFinished = true;
    response.emit('finish');
    response.emit('close');
  };
  return { request, response, next, finish };
}

describe('LoggerMiddleware', () => {
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gives the request an ID, sends it as a header and continues', () => {
    const { request, response, next } = run();

    expect(request.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.setHeader).toHaveBeenCalledWith(
      'X-Request-Id',
      request.requestId,
    );
    expect(next).toHaveBeenCalledOnce();
  });

  it('gives every request a different ID', () => {
    expect(run().request.requestId).not.toBe(run().request.requestId);
  });

  it('keeps an ID the request already has, so every log of it agrees', () => {
    const { request, response } = run({ requestId: 'already-given' });

    expect(request.requestId).toBe('already-given');
    expect(response.setHeader).toHaveBeenCalledWith(
      'X-Request-Id',
      'already-given',
    );
  });

  it('logs the method, path, status and time when the response is finished', () => {
    const { request, finish } = run();
    expect(log).not.toHaveBeenCalled();

    finish(404);

    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toMatch(
      /^GET \/api\/v1\/vehicles\/my 404 \d+ms /,
    );
    expect(log.mock.calls[0][0]).toContain(request.requestId);
  });

  it('never logs the query string, which can hold phone numbers and locations', () => {
    const { finish } = run({
      originalUrl: '/api/v1/rides/quote?pickup_lat=23.75&phone=01711000000',
    });

    finish(200);

    expect(log.mock.calls[0][0]).toMatch(/^GET \/api\/v1\/rides\/quote 200 /);
    expect(log.mock.calls[0][0]).not.toContain('?');
  });

  it('never logs the secret of an SOS tracking link', () => {
    const { finish } = run({ originalUrl: `/api/v1/track/${'k'.repeat(43)}` });

    finish(200);

    expect(log.mock.calls[0][0]).toMatch(/^GET \/api\/v1\/track\/:x 200 /);
  });

  it('logs 499 when the client goes away before the answer', () => {
    const { response } = run();

    response.emit('close');

    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toMatch(/^GET \/api\/v1\/vehicles\/my 499 /);
  });
});
