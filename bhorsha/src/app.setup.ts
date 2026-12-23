import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { validationExceptionFactory } from './common/filters/validation-exception.factory.js';
import { AuditInterceptor } from './common/interceptors/audit.interceptor.js';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor.js';
import { TimingInterceptor } from './common/interceptors/timing.interceptor.js';
import { TransformInterceptor } from './common/interceptors/transform.interceptor.js';
import { webGateway } from './common/middleware/web-gateway.js';

/**
 * The /api/v1 prefix, request validation, the response envelope, Idempotency-Key and the audit log.
 * main.ts and the e2e tests both call it, so the tests see what clients see.
 */
export function configureApp(app: INestApplication): void {
  // First, so every limit and log after it sees the visitor and not the web app's server.
  app.use(webGateway(app.get(ConfigService).get<string>('WEB_GATEWAY_SECRET')));
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
    }),
  );
  app.useGlobalInterceptors(
    new TimingInterceptor(),
    new TransformInterceptor(),
    // Before the audit interceptor: a replayed answer runs nothing, so it writes no audit row.
    app.get(IdempotencyInterceptor),
    // Last, so it runs closest to the route and sees the result before the envelope.
    app.get(AuditInterceptor),
  );
}
