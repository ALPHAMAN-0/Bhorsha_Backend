import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type Observable, tap } from 'rxjs';

@Injectable()
export class TimingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Timing');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const start = performance.now();

    const record = (): void => {
      const ms = Math.round(performance.now() - start);
      if (!response.headersSent) {
        response.setHeader('X-Response-Time', `${ms}ms`);
      }
      // Without the query string, which can hold phone numbers and locations.
      this.logger.log(`${request.method} ${request.originalUrl.split('?', 1)[0]} ${ms}ms`);
    };

    return next.handle().pipe(tap({ next: record, error: record }));
  }
}