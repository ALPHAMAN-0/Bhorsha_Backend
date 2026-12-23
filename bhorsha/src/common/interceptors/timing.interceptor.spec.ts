import { type CallHandler, type ExecutionContext, Logger } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { TimingInterceptor } from './timing.interceptor.js';

function contextFor(originalUrl: string): ExecutionContext {
  const request = { method: 'GET', originalUrl };
  const response = { headersSent: false, setHeader: vi.fn() };
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ExecutionContext;
}

describe('TimingInterceptor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs the path without its query string', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const next: CallHandler = { handle: () => of({ ok: true }) };

    await lastValueFrom(
      new TimingInterceptor().intercept(
        contextFor('/api/v1/rides/quote?pickupLat=23.81&phone=%2B8801712345678'),
        next,
      ),
    );

    const line = String(log.mock.calls[0][0]);
    expect(line).toMatch(/^GET \/api\/v1\/rides\/quote \d+ms$/);
    expect(line).not.toContain('8801712345678');
  });

  it('never logs the secret of an SOS tracking link', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await lastValueFrom(new TimingInterceptor().intercept(contextFor(`/api/v1/track/${'k'.repeat(43)}`), { handle: () => of({}) }));

    expect(String(log.mock.calls[0][0])).toMatch(/^GET \/api\/v1\/track\/:x \d+ms$/);
  });
});
