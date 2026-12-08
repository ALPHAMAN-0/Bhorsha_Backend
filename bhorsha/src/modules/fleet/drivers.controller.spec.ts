import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { DriversController } from './drivers.controller.js';

describe('DriversController.updateLocation rate limit', () => {
  const setup = (now: () => number) => {
    const updateLocation = vi.fn().mockResolvedValue({ ok: true });
    const controller = new DriversController({ updateLocation } as never, new RateLimiter(now));
    return { controller, updateLocation };
  };
  const dto = { lat: 23.78, lng: 90.4 } as never;

  it('answers a second ping inside one second with a 429 and Retry-After 1, without saving it', async () => {
    let now = 10_000;
    const { controller, updateLocation } = setup(() => now);
    await controller.updateLocation(5, dto);
    now += 400;
    await expect(controller.updateLocation(5, dto)).rejects.toMatchObject({
      status: 429,
      response: { code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: 1 } },
    });
    expect(updateLocation).toHaveBeenCalledTimes(1);
  });

  it('accepts the next ping one second later', async () => {
    let now = 10_000;
    const { controller, updateLocation } = setup(() => now);
    await controller.updateLocation(5, dto);
    now += 1_000;
    await controller.updateLocation(5, dto);
    expect(updateLocation).toHaveBeenCalledTimes(2);
  });

  it('limits each driver on their own', async () => {
    const { controller, updateLocation } = setup(() => 0);
    await controller.updateLocation(5, dto);
    await controller.updateLocation(6, dto);
    expect(updateLocation).toHaveBeenCalledTimes(2);
  });
});
