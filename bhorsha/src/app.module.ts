import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { RateLimitModule } from './common/rate-limit/rate-limiter.js';
import { IdempotencyModule } from './common/idempotency/idempotency.module.js';
import { AuditInterceptor } from './common/interceptors/audit.interceptor.js';
import { LoggerMiddleware } from './common/middleware/logger.middleware.js';
import { validateEnv } from './config/env.validation.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { FloodModule } from './modules/flood/flood.module.js';
import { FleetModule } from './modules/fleet/fleet.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { LedgerModule } from './modules/ledger/ledger.module.js';
import { NotifyModule } from './modules/notify/notify.module.js';
import { RealtimeModule } from './modules/realtime/realtime.module.js';
import { PricingModule } from './modules/pricing/pricing.module.js';
import { SafetyModule } from './modules/safety/safety.module.js';
import { SharingModule } from './modules/sharing/sharing.module.js';
import { TripsModule } from './modules/trips/trips.module.js';
import { TrustModule } from './modules/trust/trust.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true, // reads bhorsha/.env
      validate: validateEnv,
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.getOrThrow<string>('DB_HOST'),
        port: Number(config.getOrThrow<string>('DB_PORT')),
        username: config.getOrThrow<string>('DB_USER'),
        password: config.get<string>('DB_PASSWORD') || '',
        database: config.getOrThrow<string>('DB_NAME'),
        autoLoadEntities: true,
        synchronize: false, // the Docker image already creates the tables
        parseInt8: true,
        logging: config.get('DB_LOGGING') === 'true',
        // Hosted Postgres (Neon) only accepts SSL; the local Docker database has none.
        ssl: config.get('DB_SSL') === 'true',
        extra: {
          max: Number(config.get('DB_POOL_MAX', 10)),
          // A request waiting for a pool connection fails after this long instead of hanging.
          connectionTimeoutMillis: Number(config.get('DB_CONNECTION_TIMEOUT_MS', 10_000)),
        },
      }),
    }),
    RateLimitModule, // in-memory sliding-window limits (tickets, location pings, socket joins)
    IdempotencyModule, // Idempotency-Key on booking, accept, join and payment (README §8)
    // The modules of README section 8, each in src/modules, each writing only its own tables
    // (doc/databaseSQL.md section 1). Routes are registered in this order, and Swagger lists
    // its groups in that order: Driver Domain, then Auth, Users, Drivers (Admin), Fare rules,
    // then Support.
    FleetModule,
    IdentityModule,
    PricingModule,
    FloodModule,
    TripsModule,
    SharingModule,
    SafetyModule,
    TrustModule,
    AuditModule,
    NotifyModule,
    LedgerModule,
    RealtimeModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Registered here (not in main.ts) so e2e tests that build AppModule get it too.
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Created here so it can use AuditLogsService; app.setup.ts puts it in the request chain.
    AuditInterceptor,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LoggerMiddleware).forRoutes('{*splat}');
  }
}
