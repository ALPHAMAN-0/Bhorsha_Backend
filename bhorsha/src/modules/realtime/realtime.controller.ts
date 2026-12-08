import { Controller, Get, Inject, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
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
  ) {}

  @Post('realtime/ticket')
  @ApiOperation({
    summary: 'Get a one-time socket ticket',
    description:
      'For a web app that keeps the JWT in an httpOnly cookie behind a server-side proxy: the proxy calls this with the ' +
      'cookie\'s token and gives the ticket to the browser, which opens a socket with `auth: { ticket }`. ' +
      'Valid 60 seconds, single use, bound to your user and login session.',
  })
  ticket(@CurrentUser() user: AuthUser) {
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
