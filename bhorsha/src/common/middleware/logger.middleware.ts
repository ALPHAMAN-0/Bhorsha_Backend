import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedRequest } from '../guards/auth-user.js';
import { safeUrl } from '../http/safe-path.js';

/** The status logged when the client went away before the answer (as nginx logs it). */
const CLIENT_CLOSED = 499;

/**
 * Gives every request an ID and logs the request when its response is finished.
 *
 * The ID is request.requestId, the X-Request-Id header (exposed to browser apps by
 * CORS in main.ts), meta.requestId of an error answer and request_id in audit_logs
 * and request_logs. An ID set earlier is kept, so every log of a request agrees.
 *
 * The query string is never logged: it can hold phone numbers and locations
 * (GET /rides/quote has the pickup and drop-off). Neither is a secret in the path
 * (GET /track/:token), see safePath.
 */
@Injectable()
export class LoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('Request');

  use(
    request: AuthenticatedRequest,
    response: Response,
    next: NextFunction,
  ): void {
    const start = performance.now();
    const requestId = request.requestId ?? randomUUID();
    request.requestId = requestId;
    response.setHeader('X-Request-Id', requestId);
    const path = safeUrl(request.originalUrl);

    let logged = false;
    const log = (): void => {
      if (logged) {
        return;
      }
      logged = true;
      const status = response.writableFinished
        ? response.statusCode
        : CLIENT_CLOSED;
      const ms = Math.round(performance.now() - start);
      this.logger.log(
        `${request.method} ${path} ${status} ${ms}ms requestId=${requestId}`,
      );
    };
    response.once('finish', log);
    response.once('close', log); // the client went away before the answer

    next();
  }
}
