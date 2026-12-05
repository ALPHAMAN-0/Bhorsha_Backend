import { Logger } from '@nestjs/common';
import type { Response } from 'express';
import { EventEmitter } from 'node:events';
import type { AuthenticatedRequest } from '../guards/auth-user.js';
import { LoggerMiddleware } from './logger.middleware.js';

function run() {
  const request = {
    method: 'GET',
    originalUrl: '/api/v1/vehicles/my',
  } as AuthenticatedRequest;
  const response = Object.assign(new EventEmitter(), {
    statusCode: 200,
    setHeader: vi.fn(),
  });
  const next = vi.fn();
  new LoggerMiddleware().use(request, response as unknown as Response, next);
  return { request, response, next };
}

describe('LoggerMiddleware', () => {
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

  it('logs the method, path, status and time when the response is finished', () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const { request, response } = run();
    expect(log).not.toHaveBeenCalled();

    response.statusCode = 404;
    response.emit('finish');

    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toMatch(
      /^GET \/api\/v1\/vehicles\/my 404 \d+ms /,
    );
    expect(log.mock.calls[0][0]).toContain(request.requestId);
  });
});
