import { HttpException } from '@nestjs/common';
import { RateLimiter } from './rate-limiter.js';

describe('RateLimiter', () => {
  it('allows up to the limit inside the window, then says how long to wait', () => {
    let now = 1_000;
    const limiter = new RateLimiter(() => now);
    expect(limiter.hit('k', 2, 10_000)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    now += 1_000;
    expect(limiter.hit('k', 2, 10_000).allowed).toBe(true);
    now += 1_000;
    expect(limiter.hit('k', 2, 10_000)).toEqual({ allowed: false, retryAfterSeconds: 8 });
  });

  it('slides: a hit leaves the window after windowMs', () => {
    let now = 0;
    const limiter = new RateLimiter(() => now);
    limiter.hit('k', 1, 1_000);
    now = 999;
    expect(limiter.hit('k', 1, 1_000).allowed).toBe(false);
    now = 1_000;
    expect(limiter.hit('k', 1, 1_000).allowed).toBe(true);
  });

  it('a refused hit is not counted', () => {
    let now = 0;
    const limiter = new RateLimiter(() => now);
    limiter.hit('k', 1, 1_000);
    for (let i = 0; i < 50; i++) {
      limiter.hit('k', 1, 1_000);
    }
    now = 1_000;
    expect(limiter.hit('k', 1, 1_000).allowed).toBe(true);
  });

  it('keeps keys apart', () => {
    const limiter = new RateLimiter(() => 0);
    expect(limiter.hit('a', 1, 1_000).allowed).toBe(true);
    expect(limiter.hit('b', 1, 1_000).allowed).toBe(true);
    expect(limiter.hit('a', 1, 1_000).allowed).toBe(false);
  });

  it('enforce throws a 429 with retryAfterSeconds in the details', () => {
    const limiter = new RateLimiter(() => 0);
    limiter.enforce('k', 1, 5_000, 'Slow down');
    try {
      limiter.enforce('k', 1, 5_000, 'Slow down');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
      expect((error as HttpException).getResponse()).toMatchObject({
        message: 'Slow down',
        details: { retryAfterSeconds: 5 },
      });
    }
  });

  it('forgets idle keys so memory stays bounded', () => {
    let now = 0;
    const limiter = new RateLimiter(() => now);
    for (let i = 0; i < 5_000; i++) {
      limiter.hit(`k${i}`, 1, 1_000);
    }
    expect(limiter.size).toBe(5_000);
    now = 5_000;
    for (let i = 0; i < 2_000; i++) {
      limiter.hit('busy', 1, 1_000);
    }
    expect(limiter.size).toBeLessThan(10);
  });

  describe('limitOutcome', () => {
    const limit = { key: 'pin', max: 2, windowMs: 1_000, message: 'Too many wrong PINs' };
    const wrong = () => Promise.reject(new Error('Wrong PIN'));
    const isWrong = (error: unknown) => error instanceof Error && error.message === 'Wrong PIN';

    it('counts only the outcome it is about', async () => {
      const limiter = new RateLimiter(() => 0);
      for (let i = 0; i < 5; i++) {
        await expect(limiter.limitOutcome(limit, () => Promise.resolve('ok'), isWrong)).resolves.toBe('ok');
        await expect(
          limiter.limitOutcome(limit, () => Promise.reject(new Error('Arrive first')), isWrong),
        ).rejects.toThrow('Arrive first');
      }
      await expect(limiter.limitOutcome(limit, wrong, isWrong)).rejects.toThrow('Wrong PIN');
      await expect(limiter.limitOutcome(limit, wrong, isWrong)).rejects.toThrow('Wrong PIN');
      // The limit is reached: not even the right answer is tried.
      const work = vi.fn(() => Promise.resolve('ok'));
      await expect(limiter.limitOutcome(limit, work, isWrong)).rejects.toMatchObject({ status: 429 });
      expect(work).not.toHaveBeenCalled();
    });

    it('lets no more than the limit run at once', async () => {
      const limiter = new RateLimiter(() => 0);
      const work = vi.fn(wrong);
      const results = await Promise.allSettled(
        Array.from({ length: 50 }, () => limiter.limitOutcome(limit, work, isWrong)),
      );
      expect(work).toHaveBeenCalledTimes(2);
      expect(results.every((r) => r.status === 'rejected')).toBe(true);
    });
  });

  it('reset drops a key', () => {
    const limiter = new RateLimiter(() => 0);
    limiter.hit('k', 1, 1_000);
    limiter.reset('k');
    expect(limiter.hit('k', 1, 1_000).allowed).toBe(true);
  });
});
