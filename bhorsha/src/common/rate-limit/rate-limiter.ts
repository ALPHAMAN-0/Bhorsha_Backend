import { Global, Module } from '@nestjs/common';
import { tooManyRequests } from '../../modules/identity/login-limits.service.js';

export interface RateLimitResult {
  allowed: boolean;
  /** Whole seconds until the oldest counted hit leaves the window (0 when allowed). */
  retryAfterSeconds: number;
}

/** Idle keys are looked for after this many hits, so the sweep costs O(1) amortised per hit. */
const SWEEP_EVERY_HITS = 1_000;

/**
 * A small in-memory sliding-window limiter: "at most `limit` hits per `windowMs` for a key".
 * It is per API instance (no Redis round trip on a location ping); with several instances a
 * client can get at most limit x instances. Refused hits are not counted.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { times: number[]; windowMs: number }>();
  private sinceSweep = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  hit(key: string, limit: number, windowMs: number): RateLimitResult {
    const now = this.now();
    if (++this.sinceSweep >= SWEEP_EVERY_HITS) {
      this.sweep(now);
    }
    const entry = this.hits.get(key) ?? { times: [], windowMs };
    entry.windowMs = windowMs;
    const fresh = entry.times.findIndex((at) => at > now - windowMs);
    entry.times = fresh === -1 ? [] : entry.times.slice(fresh);
    if (entry.times.length >= limit) {
      this.hits.set(key, entry);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.times[0] + windowMs - now) / 1000)) };
    }
    entry.times.push(now);
    this.hits.set(key, entry);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /** Like hit, but throws the API's 429 (with Retry-After) when the limit is reached. */
  enforce(key: string, limit: number, windowMs: number, message: string): void {
    const result = this.hit(key, limit, windowMs);
    if (!result.allowed) {
      throw tooManyRequests(message, result.retryAfterSeconds);
    }
  }

  /**
   * A limit on one outcome only: a wrong PIN, or an SOS that went out. The try is counted before
   * `work` runs, so many at once cannot slip past, and given back when its outcome does not count.
   * `counts` gets the error `work` ended with, or null when it succeeded.
   */
  async limitOutcome<T>(
    limit: { key: string; max: number; windowMs: number; message: string },
    work: () => Promise<T>,
    counts: (error: unknown) => boolean,
  ): Promise<T> {
    this.enforce(limit.key, limit.max, limit.windowMs, limit.message);
    let error: unknown = null;
    try {
      return await work();
    } catch (thrown) {
      error = thrown;
      throw thrown;
    } finally {
      if (!counts(error)) {
        this.hits.get(limit.key)?.times.pop();
      }
    }
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  get size(): number {
    return this.hits.size;
  }

  private sweep(now: number): void {
    this.sinceSweep = 0;
    for (const [key, entry] of this.hits) {
      const last = entry.times[entry.times.length - 1];
      if (last === undefined || last <= now - entry.windowMs) {
        this.hits.delete(key);
      }
    }
  }
}

/** One limiter for the whole API process. */
@Global()
@Module({ providers: [{ provide: RateLimiter, useFactory: () => new RateLimiter() }], exports: [RateLimiter] })
export class RateLimitModule {}
