import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedRequest } from '../guards/auth-user.js';

/** Gives every request an ID and logs the request when its response is finished. */
@Injectable()
export class LoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('Request');

  use(
    request: AuthenticatedRequest,
    response: Response,
    next: NextFunction,
  ): void {
    const start = performance.now();
    const requestId = randomUUID();
    request.requestId = requestId;
    response.setHeader('X-Request-Id', requestId);

    response.on('finish', () => {
      const ms = Math.round(performance.now() - start);
      this.logger.log(
        `${request.method} ${request.originalUrl} ${response.statusCode} ${ms}ms requestId=${requestId}`,
      );
    });

    next();
  }
}
