import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { TransformInterceptor } from './transform.interceptor.js';

function answer(body: unknown, { status = 200, type }: { status?: number; type?: string } = {}) {
  const response = { statusCode: status, getHeader: (name: string) => (name === 'Content-Type' ? type : undefined) };
  const context = { switchToHttp: () => ({ getResponse: () => response }) } as unknown as ExecutionContext;
  const next: CallHandler = { handle: () => of(body) };
  return lastValueFrom(new TransformInterceptor().intercept(context, next));
}

describe('TransformInterceptor', () => {
  it('puts every answer in the envelope', async () => {
    expect(await answer({ id: 1 })).toEqual({ success: true, message: 'OK', data: { id: 1 }, meta: {} });
    expect(await answer(undefined, { status: 201 })).toEqual({ success: true, message: 'Created', data: null, meta: {} });
    expect(await answer({ data: [1], meta: { page: 1 } })).toEqual({ success: true, message: 'OK', data: [1], meta: { page: 1 } });
    expect(await answer('text')).toEqual({ success: true, message: 'OK', data: 'text', meta: {} });
  });

  it('sends nothing with a 204, and a page for people as it is', async () => {
    expect(await answer({ id: 1 }, { status: 204 })).toBeUndefined();
    expect(await answer('<!doctype html>', { type: 'text/html; charset=utf-8' })).toBe('<!doctype html>');
  });
});
