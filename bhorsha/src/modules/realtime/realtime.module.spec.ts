import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { Test } from '@nestjs/testing';
import { io } from 'socket.io-client';
import { DataSource } from 'typeorm';
import { IdentityModule } from '../identity/identity.module.js';
import { SessionsService } from '../identity/sessions.service.js';
import { RateLimitModule } from '../../common/rate-limit/rate-limiter.js';
import { Role } from '../identity/entities/user.entity.js';
import { LocationService } from './location.service.js';
import { InMemoryLocationStore, LOCATION_STORE } from './location-store.js';
import { RealtimeController } from './realtime.controller.js';
import { RealtimeModule } from './realtime.module.js';
import { RealtimeService } from './realtime.service.js';

/** Stands in for IdentityModule: the two things RealtimeModule imports from it. */
@Global()
@Module({
  imports: [JwtModule.register({ secret: 'test-secret-test-secret-test-secret-32' })],
  providers: [
    {
      provide: SessionsService,
      useValue: {
        authenticate: async () => ({ id: 2, role: Role.SUPPORT, suspendedUntil: null, sessionId: 's' }),
        onSessionEnded: () => undefined,
        liveSessionIds: async () => new Set<string>(),
      },
    },
    { provide: DataSource, useValue: { query: async () => [] } },
  ],
  exports: [SessionsService, JwtModule, DataSource],
})
class FakeIdentityModule {}

describe('RealtimeModule wiring', () => {
  it('builds with no REDIS_URL: in-memory store, gateways listening, controller routed', async () => {
    delete process.env.REDIS_URL;
    const module = await Test.createTestingModule({ imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), RateLimitModule, RealtimeModule] })
      .overrideModule(IdentityModule)
      .useModule(FakeIdentityModule)
      .compile();
    const app = module.createNestApplication({ logger: false });
    app.useWebSocketAdapter(new IoAdapter(app));
    await app.listen(0);
    try {
      expect(module.get(LOCATION_STORE)).toBeInstanceOf(InMemoryLocationStore);
      expect(module.get(LocationService)).toBeDefined();
      expect(module.get(RealtimeService)).toBeDefined();
      expect(module.get(RealtimeController)).toBeDefined();

      const url = (await app.getUrl()).replace('[::1]', 'localhost');
      const ops = io(`${url}/ops`, { auth: { token: await module.get(JwtService).signAsync({ sub: 2, sid: 's' }) }, transports: ['websocket'], reconnection: false });
      await new Promise<void>((resolve, reject) => {
        ops.on('connect', resolve);
        ops.on('connect_error', reject);
      });
      ops.disconnect();
    } finally {
      await app.close();
    }
  });
});
