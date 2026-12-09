import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { IdentityModule } from '../identity/identity.module.js';
import { BreadcrumbRetentionService } from './breadcrumb-retention.service.js';
import { DriverGateway, OpsGateway, RiderGateway } from './realtime.gateways.js';
import { LocationService } from './location.service.js';
import { InMemoryLocationStore, LOCATION_STORE } from './location-store.js';
import { OpsLiveService } from './ops-live.service.js';
import { RealtimeController } from './realtime.controller.js';
import { RealtimeService } from './realtime.service.js';
import { RedisLocationStore } from './redis-location-store.js';
import { RideAccessService } from './ride-access.service.js';
import { RideLocationService } from './ride-location.service.js';
import { SocketAuthService } from './socket-auth.service.js';
import { SocketHubService } from './socket-hub.service.js';
import { InMemoryTicketStore, RedisTicketStore, TICKET_STORE } from './ticket-store.js';

const REDIS = 'REALTIME_REDIS';

/**
 * The real-time layer (README §10): live driver locations, the three Socket.IO namespaces and
 * the hints about ride changes. Global, so trips and fleet can inject RealtimeService.
 *
 * With REDIS_URL the locations and tickets live in Redis (the socket traffic between API
 * instances needs the adapter set in main.ts); without it everything is in memory, which is
 * right for local development, unit tests and one free Render instance.
 */
@Global()
@Module({
  imports: [IdentityModule], // SessionsService and the JWT verifier for the handshake
  controllers: [RealtimeController],
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Redis | null => {
        const url = config.get<string>('REDIS_URL');
        if (!url) {
          return null;
        }
        const redis = new Redis(url, { maxRetriesPerRequest: 2 });
        // An unreachable Redis is retried by ioredis; it must not crash the process.
        redis.on('error', (error: Error) => new Logger('Redis').warn(error.message));
        return redis;
      },
    },
    {
      provide: LOCATION_STORE,
      inject: [REDIS],
      useFactory: (redis: Redis | null) => (redis ? new RedisLocationStore(redis) : new InMemoryLocationStore()),
    },
    {
      provide: TICKET_STORE,
      inject: [REDIS],
      useFactory: (redis: Redis | null) => (redis ? new RedisTicketStore(redis) : new InMemoryTicketStore()),
    },
    RealtimeService,
    LocationService,
    BreadcrumbRetentionService,
    RideAccessService,
    SocketAuthService,
    SocketHubService,
    OpsLiveService,
    RideLocationService,
    DriverGateway,
    RiderGateway,
    OpsGateway,
  ],
  exports: [RealtimeService, LocationService],
})
export class RealtimeModule {}
