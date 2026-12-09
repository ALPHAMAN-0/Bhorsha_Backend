import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IdempotencyInterceptor } from '../interceptors/idempotency.interceptor.js';
import { IdempotencyRecord } from './idempotency-record.entity.js';
import { IdempotencyService } from './idempotency.service.js';

/**
 * Idempotency-Key support for every module (README §8). Global, because bookings (trips),
 * accepts (trips, dispatch), joins (sharing) and payments (ledger) all need it. app.setup.ts
 * puts IdempotencyInterceptor in the request chain; routes opt in with @Idempotent().
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([IdempotencyRecord])],
  providers: [IdempotencyService, IdempotencyInterceptor],
  exports: [IdempotencyService, IdempotencyInterceptor],
})
export class IdempotencyModule {}
