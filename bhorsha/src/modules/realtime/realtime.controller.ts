import { Controller, Get, Inject, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags, ApiTooManyRequestsResponse } from '@nestjs/swagger';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { OpsLiveService } from './ops-live.service.js';
import { RideLocationService } from './ride-location.service.js';
import { SocketAuthService } from './socket-auth.service.js';

/** The REST side of the real-time layer (README §10). The sockets themselves are in the gateways. */
@ApiTags('Realtime')
@Controller()
export class RealtimeController {
  constructor(
    @Inject(SocketAuthService) private readonly socketAuth: SocketAuthService,
    @Inject(OpsLiveService) private readonly opsLive: OpsLiveService,
    @Inject(RideLocationService) private readonly rideLocation: RideLocationService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  @Post('realtime/ticket')
  @ApiOperation({
    summary: 'Get a one-time socket ticket',
    description:
      'For a web app that keeps the JWT in an httpOnly cookie behind a server-side proxy: the proxy calls this with the ' +
      'cookie\'s token and gives the ticket to the browser, which opens a socket with `auth: { ticket }`. ' +
      'Valid 60 seconds, single use, bound to your user and login session. Limits: 5 tickets a minute per login ' +
      'session and 10 a minute per user (429 with Retry-After).',
  })
  @ApiTooManyRequestsResponse({ description: 'Too many tickets asked for: wait for Retry-After seconds' })
  async ticket(@CurrentUser() user: AuthUser) {
    // A ticket lives 60 s, so 5 a minute per session means at most 5 live tickets per session.
    if (user.sessionId) {
      this.limiter.enforce(`ticket:session:${user.sessionId}`, 5, 60_000, 'Too many socket tickets for this login: wait a moment');
    }
    this.limiter.enforce(`ticket:user:${user.id}`, 10, 60_000, 'Too many socket tickets: wait a moment');
    return this.socketAuth.issueTicket(user);
  }

  @Get('ops/live')
  @Roles(Role.SUPPORT, Role.ADMIN)
  @ApiOperation({
    summary: 'Live snapshot for the ops map (Support, Admin)',
    description:
      'Online drivers with their last location, vehicle types and current ride, and the active rides with status and ' +
      'version. Load it first, then follow the /ops socket for changes.',
  })
  live() {
    return this.opsLive.snapshot();
  }

  @Get('rides/:id/driver-location')
  @ApiOperation({
    summary: 'The ride\'s driver, last known location (REST fallback for the socket)',
    description:
      'For the ride\'s own passengers, its driver and staff. Returns the driver\'s position and its age in seconds, ' +
      'nothing about other riders.',
  })
  driverLocation(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.rideLocation.lastKnown(user, id);
  }
}
