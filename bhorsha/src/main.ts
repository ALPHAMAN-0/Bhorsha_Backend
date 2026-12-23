import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { showPublicRoutesAsPublic } from './common/decorators/public.decorator.js';
import { corsOrigins } from './config/cors.js';
import { RealtimeIoAdapter } from './modules/realtime/realtime-io.adapter.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const logger = new Logger('Bootstrap');

  configureApp(app);
  // The driver app (driver-app/) calls the API from the browser, and the web app opens its live
  // connection there. They may read X-Request-Id, the reference code a user quotes to Support.
  app.enableCors({
    origin: corsOrigins(process.env.CORS_ORIGINS),
    exposedHeaders: ['X-Request-Id'],
  });
  // Socket.IO (README §10): the same origins as the REST API; Redis fans events out across instances.
  app.useWebSocketAdapter(
    new RealtimeIoAdapter(app, corsOrigins(process.env.CORS_ORIGINS), process.env.REDIS_URL || undefined),
  );
  // Behind proxies (Render), the client's address is in X-Forwarded-For. Express takes it from
  // there only for this many proxies: never more, or a client could write its own address.
  const proxies = Number(app.get(ConfigService).get<string>('TRUST_PROXY') || 0);
  if (proxies > 0) {
    app.set('trust proxy', proxies);
  }
  // On a stop signal (a new deploy), close cleanly: the request logs still waiting in memory
  // are saved before the database connection closes.
  app.enableShutdownHooks();

  // Configure Swagger Documentation at /api/docs
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Bhorsha (ভরসা) - Rider Domain API')
    .setDescription(
      'Fair Ride-Hailing & Ride-Sharing Platform for Dhaka\n\n' +
      '### How to Authenticate in Swagger:\n' +
      'Log in with **POST /auth/login**, press **Authorize** and paste the `accessToken`.\n\n' +
      'Development only (`ALLOW_X_USER_ID=true` in .env): without a token you can instead type a user id in the **`x-user-id`** box of an endpoint. ' +
      'Seed users: `3` and `4` are riders, `5` is driver Karim, `2` and `10` are Support Officers, `1` is the Admin. ' +
      'When you have authorized, the token wins and `x-user-id` is ignored.',
    )
    .addTag('Rider Domain', '13 Core Endpoints: Quotes, Booking, Join Requests, Ratings, and SOS')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
    // Every endpoint needs the token except the @Public() ones (register, login).
    .addSecurityRequirements('bearer')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  showPublicRoutesAsPublic(document);
  SwaggerModule.setup('api/docs', app, document, {
    customSiteTitle: 'Bhorsha Rider API Docs',
    customCss: `
      .swagger-ui .info .title small,
      .swagger-ui .info .title .version-pragma {
        display: none !important;
      }
    `,
  });

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  logger.log(`🚀 Bhorsha API running at: http://localhost:${port}/api/v1`);
  logger.log(`📚 Interactive Swagger UI available at: http://localhost:${port}/api/docs`);
}
await bootstrap();
