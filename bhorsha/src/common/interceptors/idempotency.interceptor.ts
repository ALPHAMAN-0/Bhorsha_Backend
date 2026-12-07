import {
  type CallHandler,
  ConflictException,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { catchError, concatMap, from, type Observable, of } from 'rxjs';
import { IDEMPOTENT_KEY, readIdempotencyKey } from '../decorators/idempotency-key.decorator.js';
import type { AuthenticatedRequest } from '../guards/auth-user.js';
import { IdempotencyService, requestHash } from '../idempotency/idempotency.service.js';

/**
 * Same Idempotency-Key, same answer (README §8). On a route marked @Idempotent():
 * - the first request with a key runs, and its answer is kept for 24 hours;
 * - a repeat with the same key and body gets that answer again (header Idempotent-Replayed:
 *   true) and runs nothing, so no second booking, accept, audit row or payment;
 * - a repeat while the first one is still running gets 409;
 * - the same key with a different request gets 422;
 * - a request that fails keeps no answer, so the client may retry it with the same key.
 *
 * It runs after the guards (keys belong to the logged-in user) and before the audit
 * interceptor, so a replay writes no second audit row.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Idempotency');

  constructor(
    private readonly reflector: Reflector,
    private readonly keys: IdempotencyService,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const marked = this.reflector.get<boolean | undefined>(IDEMPOTENT_KEY, context.getHandler());
    if (!marked || context.getType() !== 'http') {
      return next.handle();
    }
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const response = context.switchToHttp().getResponse<Response>();
    const key = readIdempotencyKey(request);
    const user = request.user;
    if (!user) {
      return next.handle(); // @Public() routes are never marked; the guard already refused others
    }
    const route = String((request.route as { path?: string } | undefined)?.path ?? request.path);
    const hash = requestHash({
      method: request.method,
      route,
      params: request.params,
      query: request.query,
      body: request.body ?? null,
    });

    const claim = await this.keys.claim(user.id, key, request.method, route, hash);
    switch (claim.kind) {
      case 'replay':
        response.setHeader('Idempotent-Replayed', 'true');
        return of(claim.body);
      case 'running':
        throw new ConflictException(
          'A request with this Idempotency-Key is still running: wait for its answer, then retry',
        );
      case 'mismatch':
        throw new UnprocessableEntityException(
          'This Idempotency-Key was already used for a different request: send a new key for a new action',
        );
      case 'new':
        return next.handle().pipe(
          concatMap((body: unknown) =>
            from(
              this.keys.complete(claim.id, body).then(
                () => body,
                (error: unknown) => {
                  // The action is done; only its replay copy is missing. Answer normally.
                  this.logger.error(
                    `Could not keep the answer for Idempotency-Key row ${claim.id}: ${(error as Error).message}`,
                  );
                  return body;
                },
              ),
            ),
          ),
          catchError((error: unknown) =>
            from(
              this.keys.release(claim.id).then(
                () => Promise.reject(error),
                () => Promise.reject(error),
              ),
            ),
          ),
        );
    }
  }
}
