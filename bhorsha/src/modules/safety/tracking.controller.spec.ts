import { GoneException, Logger, NotFoundException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import type { SafetyService } from './safety.service.js';
import { EMERGENCY_CALL } from './sos-tracking.js';
import { PAGE_CSP } from './tracking-page.js';
import { TrackingController } from './tracking.controller.js';

const view = {
  status: 'LIVE', person_first_name: 'Nusrat', sos_at: new Date(), expires_at: new Date(), position: null, sos_position: null,
  ride: null, emergency: EMERGENCY_CALL,
};

function setup(track: () => Promise<unknown> = async () => view) {
  const controller = new TrackingController({ track } as unknown as SafetyService, new RateLimiter());
  const open = async (browser: boolean) => {
    const headers: Record<string, string> = {};
    const res = { vary: vi.fn(), set: (values: object) => Object.assign(headers, values), status: vi.fn() };
    const req = { accepts: () => (browser ? 'html' : 'json') };
    const body = await controller.track('t', '203.0.113.7', req as unknown as Request, res as unknown as Response);
    return { body, headers, status: res.status, vary: res.vary };
  };
  return { open };
}

describe('TrackingController (R15)', () => {
  it('gives an app the data and a browser the page', async () => {
    const { open } = setup();
    const app = await open(false);
    expect(app.body).toBe(view);
    expect(app.headers).toEqual({});
    const browser = await open(true);
    expect(browser.body).toContain('Nusrat sent an SOS');
    expect(browser.headers).toMatchObject({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP });
    expect(browser.status).not.toHaveBeenCalled();
    expect(browser.vary).toHaveBeenCalledWith('Accept');
  });

  it('explains an unknown and an ended link in the browser, with the same status', async () => {
    for (const [error, status, text] of [
      [new NotFoundException(), 404, 'We do not know this link'],
      [new GoneException(), 410, 'This link has ended'],
    ] as const) {
      const { open } = setup(() => Promise.reject(error));
      await expect(open(false)).rejects.toBe(error);
      const page = await open(true);
      expect(page.status).toHaveBeenCalledWith(status);
      expect(page.body).toContain(text);
    }
  });

  it('shows and logs an unexpected error without its details', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const page = await setup(() => Promise.reject(new Error('connection to 10.0.0.5 lost'))).open(true);
    expect(page.status).toHaveBeenCalledWith(500);
    expect(page.body).not.toContain('10.0.0.5');
    expect(logged).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it('limits how often one address opens links, on the page too', async () => {
    const { open } = setup();
    for (let i = 0; i < 30; i++) await open(i % 2 === 0);
    await expect(open(false)).rejects.toMatchObject({ status: 429 });
    expect((await open(true)).status).toHaveBeenCalledWith(429);
  });
});
