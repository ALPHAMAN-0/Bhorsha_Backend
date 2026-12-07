import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { IntervalJob } from '../jobs/interval-job.js';

/** How long an answer is kept (README §8). */
export const KEEP_KEYS = '24 hours';
/** A request still IN_PROGRESS after this long died with its server: a retry may run it again. */
const ABANDONED_AFTER = '2 minutes';
const SWEEP_EVERY_MS = 60 * 60_000;

/** What a new request with an Idempotency-Key should do. */
export type Claim =
  /** First time: run the request, then call complete(id, body), or release(id) if it failed. */
  | { kind: 'new'; id: number }
  /** Already answered: send this body again without running anything. */
  | { kind: 'replay'; body: unknown }
  /** The first request with this key is still running: 409. */
  | { kind: 'running' }
  /** The key was used for a different request: 422. */
  | { kind: 'mismatch' };

interface ExistingKey {
  id: number;
  request_hash: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  response_body: unknown;
  expired: boolean;
  abandoned: boolean;
}

/** What a request is: the same key must always come with the same request. */
export function requestHash(parts: {
  method: string;
  route: string;
  params: unknown;
  query: unknown;
  body: unknown;
}): string {
  return createHash('sha256').update(canonicalJson(parts)).digest('hex');
}

/** JSON with object keys sorted, so {a,b} and {b,a} hash the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/**
 * Saves and looks up idempotency_keys rows for IdempotencyInterceptor. The unique
 * (user_id, key) index decides races: of two requests with the same key, exactly one inserts
 * the row and runs; the other is told the first is still running.
 */
@Injectable()
export class IdempotencyService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly job = new IntervalJob('IdempotencyKeySweep', SWEEP_EVERY_MS, () => this.sweep());

  constructor(private readonly dataSource: DataSource) {}

  onApplicationBootstrap(): void {
    this.job.start(60_000);
  }

  onModuleDestroy(): void {
    this.job.stop();
  }

  async claim(
    userId: number,
    key: string,
    method: string,
    route: string,
    hash: string,
  ): Promise<Claim> {
    // Two rounds at most: a key past its 24 hours is deleted, then claimed afresh.
    for (let round = 0; round < 2; round += 1) {
      const [inserted]: { id: number }[] = await this.dataSource.query(
        `INSERT INTO idempotency_keys (user_id, key, method, route, request_hash)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, key) DO NOTHING
         RETURNING id`,
        [userId, key, method, route, hash],
      );
      if (inserted) {
        return { kind: 'new', id: Number(inserted.id) };
      }
      const [existing]: ExistingKey[] = await this.dataSource.query(
        `SELECT id, request_hash, status, response_body,
                created_at < now() - $3::interval AS expired,
                created_at < now() - $4::interval AS abandoned
           FROM idempotency_keys
          WHERE user_id = $1 AND key = $2`,
        [userId, key, KEEP_KEYS, ABANDONED_AFTER],
      );
      if (!existing) {
        continue; // deleted between the two statements: claim it again
      }
      if (existing.expired) {
        await this.dataSource.query(
          'DELETE FROM idempotency_keys WHERE id = $1 AND created_at < now() - $2::interval',
          [existing.id, KEEP_KEYS],
        );
        continue;
      }
      if (existing.request_hash !== hash) {
        return { kind: 'mismatch' };
      }
      if (existing.status === 'COMPLETED') {
        return { kind: 'replay', body: existing.response_body };
      }
      if (existing.abandoned) {
        const [taken]: { id: number }[] = await this.dataSource.query(
          `UPDATE idempotency_keys SET created_at = now()
            WHERE id = $1 AND status = 'IN_PROGRESS' AND created_at < now() - $2::interval
           RETURNING id`,
          [existing.id, ABANDONED_AFTER],
        );
        if (taken) {
          return { kind: 'new', id: Number(taken.id) };
        }
      }
      return { kind: 'running' };
    }
    return { kind: 'running' };
  }

  /** Keeps the answer, so a repeat gets it again. */
  async complete(id: number, body: unknown): Promise<void> {
    await this.dataSource.query(
      `UPDATE idempotency_keys
          SET status = 'COMPLETED', response_body = $2::jsonb, completed_at = now()
        WHERE id = $1 AND status = 'IN_PROGRESS'`,
      [id, JSON.stringify(body ?? null)],
    );
  }

  /** The request failed: forget the key, so the client may retry it. */
  async release(id: number): Promise<void> {
    await this.dataSource.query(
      `DELETE FROM idempotency_keys WHERE id = $1 AND status = 'IN_PROGRESS'`,
      [id],
    );
  }

  /** Deletes keys older than 24 hours. Returns how many. */
  async sweep(): Promise<number> {
    const result: [unknown[], number] = await this.dataSource.query(
      'DELETE FROM idempotency_keys WHERE created_at < now() - $1::interval',
      [KEEP_KEYS],
    );
    return result[1] ?? 0;
  }
}
