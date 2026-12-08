import {
  BadRequestException,
  type CallHandler,
  ConflictException,
  type ExecutionContext,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of, throwError } from 'rxjs';
import { Idempotent } from '../decorators/idempotency-key.decorator.js';
import {
  type Claim,
  canonicalJson,
  type IdempotencyService,
  requestHash,
} from '../idempotency/idempotency.service.js';
import { PaymentsController } from '../../modules/ledger/payments.controller.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';

class DemoController {
  @Idempotent()
  book(this: void) {}

  plain(this: void) {}
}

/** An in-memory stand-in for idempotency_keys: one row per (user, key). */
function fakeKeys() {
  const rows = new Map<string, { hash: string; body?: unknown; done: boolean; id: number }>();
  let next = 1;
  const service = {
    claim: vi.fn(async (userId: number, key: string, _m: string, _r: string, hash: string): Promise<Claim> => {
      const row = rows.get(`${userId}:${key}`);
      if (!row) {
        const id = next++;
        rows.set(`${userId}:${key}`, { hash, done: false, id });
        return { kind: 'new', id };
      }
      if (row.hash !== hash) return { kind: 'mismatch' };
      return row.done ? { kind: 'replay', body: row.body } : { kind: 'running' };
    }),
    complete: vi.fn(async (id: number, body: unknown) => {
      for (const row of rows.values()) if (row.id === id) Object.assign(row, { done: true, body });
    }),
    release: vi.fn(async (id: number) => {
      for (const [k, row] of rows) if (row.id === id) rows.delete(k);
    }),
  };
  return { service, rows };
}

function context(handler: () => void, headers: Record<string, string>, body: unknown = { a: 1 }) {
  const setHeader = vi.fn();
  const request = {
    method: 'POST',
    route: { path: '/api/v1/rides' },
    path: '/api/v1/rides',
    params: {},
    query: {},
    headers,
    body,
    user: { id: 9, role: 'RIDER', suspendedUntil: null },
  };
  const ctx = {
    getType: () => 'http',
    getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ setHeader }) }),
  } as unknown as ExecutionContext;
  return { ctx, setHeader };
}

const handler = (value: unknown) => {
  const handle = vi.fn(() => of(value));
  return { handle } as CallHandler & { handle: typeof handle };
};

describe('IdempotencyInterceptor', () => {
  it('runs the first request and replays its answer for the same key and body', async () => {
    const { service } = fakeKeys();
    const interceptor = new IdempotencyInterceptor(new Reflector(), service as unknown as IdempotencyService);
    const first = handler({ id: 41 });
    const one = context(DemoController.prototype.book, { 'idempotency-key': 'key-1' });
    expect(await firstValueFrom(await interceptor.intercept(one.ctx, first))).toEqual({ id: 41 });

    const second = handler({ id: 99 });
    const two = context(DemoController.prototype.book, { 'idempotency-key': 'key-1' });
    expect(await firstValueFrom(await interceptor.intercept(two.ctx, second))).toEqual({ id: 41 });
    expect(second.handle).not.toHaveBeenCalled();
    expect(two.setHeader).toHaveBeenCalledWith('Idempotent-Replayed', 'true');
  });

  it('refuses the same key with a different body (422)', async () => {
    const { service } = fakeKeys();
    const interceptor = new IdempotencyInterceptor(new Reflector(), service as unknown as IdempotencyService);
    await firstValueFrom(
      await interceptor.intercept(context(DemoController.prototype.book, { 'idempotency-key': 'k' }).ctx, handler(1)),
    );
    await expect(
      interceptor.intercept(
        context(DemoController.prototype.book, { 'idempotency-key': 'k' }, { a: 2 }).ctx,
        handler(2),
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('answers 409 while the first request with the key is still running', async () => {
    const { service } = fakeKeys();
    service.claim.mockResolvedValueOnce({ kind: 'running' });
    const interceptor = new IdempotencyInterceptor(new Reflector(), service as unknown as IdempotencyService);
    await expect(
      interceptor.intercept(context(DemoController.prototype.book, { 'idempotency-key': 'k' }).ctx, handler(1)),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('needs the header on a marked route (400), and ignores routes without @Idempotent', async () => {
    const { service } = fakeKeys();
    const interceptor = new IdempotencyInterceptor(new Reflector(), service as unknown as IdempotencyService);
    await expect(
      interceptor.intercept(context(DemoController.prototype.book, {}).ctx, handler(1)),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      interceptor.intercept(context(DemoController.prototype.book, { 'idempotency-key': 'has space' }).ctx, handler(1)),
    ).rejects.toBeInstanceOf(BadRequestException);

    const plain = handler('ok');
    expect(await firstValueFrom(await interceptor.intercept(context(DemoController.prototype.plain, {}).ctx, plain))).toBe('ok');
    expect(service.claim).not.toHaveBeenCalled();
  });

  it('forgets the key when the request fails, so a retry runs again', async () => {
    const { service, rows } = fakeKeys();
    const interceptor = new IdempotencyInterceptor(new Reflector(), service as unknown as IdempotencyService);
    const failing = { handle: () => throwError(() => new ConflictException('Ride is no longer available')) };
    await expect(
      firstValueFrom(
        await interceptor.intercept(context(DemoController.prototype.book, { 'idempotency-key': 'k' }).ctx, failing),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(service.release).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(0);
  });
});

describe('money-moving payment routes need an Idempotency-Key', () => {
  it.each(['refund', 'resolveRefund'] as const)('POST %s without the header is 400 and runs nothing', async (name) => {
    const { service } = fakeKeys();
    const interceptor = new IdempotencyInterceptor(new Reflector(), service as unknown as IdempotencyService);
    const next = handler({ id: 1 });
    await expect(
      interceptor.intercept(context(PaymentsController.prototype[name] as unknown as () => void, {}).ctx, next),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(next.handle).not.toHaveBeenCalled();
    expect(service.claim).not.toHaveBeenCalled();
  });
});

describe('requestHash', () => {
  it('ignores the order of object keys but not their values', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    const base = { method: 'POST', route: '/rides', params: {}, query: {} };
    expect(requestHash({ ...base, body: { x: 1, y: 2 } })).toBe(requestHash({ ...base, body: { y: 2, x: 1 } }));
    expect(requestHash({ ...base, body: { x: 1 } })).not.toBe(requestHash({ ...base, body: { x: 2 } }));
  });
});
