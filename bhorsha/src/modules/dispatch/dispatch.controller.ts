import { Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiDriverDomain } from '../../common/decorators/api-driver-domain.decorator.js';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUserId } from '../../common/decorators/current-user-id.decorator.js';
import { Idempotent } from '../../common/decorators/idempotency-key.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { DriversService } from '../fleet/drivers.service.js';
import { Role } from '../identity/entities/user.entity.js';
import { AttemptsQueryDto } from './dto/attempts-query.dto.js';
import { DispatchService } from './dispatch.service.js';

/** The driver's side of dispatch: the offers made to them (README §11, FR-MA-2). */
@ApiDriverDomain()
@Controller('dispatch/offers')
export class DispatchOffersController {
  constructor(
    private readonly dispatch: DispatchService,
    private readonly drivers: DriversService,
  ) {}

  @ApiOperation({
    summary: 'The ride offered to me right now',
    description:
      'At most one open offer: a driver is reserved while an offer is open. It shows the fare, the trip distance and ' +
      'predicted time, the pickup ETA and the destination as a rounded area (about 1 km). Exact addresses come only ' +
      'after accepting (POST /rides/:id/accept). The same payload is pushed as the ride:offer socket event.',
  })
  @Get('my')
  async mine(@CurrentUserId() userId: number) {
    await this.drivers.findMe(userId); // drivers only
    return this.dispatch.myOffers(userId);
  }

  @ApiOperation({
    summary: 'Turn an offer down',
    description: 'The search moves on to the next driver at once. 409 when the offer already ran out or was taken.',
  })
  @Idempotent()
  @Audit('DISPATCH_OFFER_DECLINED', 'dispatch_attempts')
  @Post(':id/decline')
  @HttpCode(HttpStatus.OK)
  async decline(@CurrentUserId() userId: number, @Param('id', ParseIntPipe) offerId: number) {
    await this.drivers.findMe(userId);
    return this.dispatch.decline(userId, offerId);
  }
}

/** The rider's side: ask again after "no drivers". */
@ApiTags('Rider Domain')
@Controller('rides')
export class DispatchRetryController {
  constructor(private readonly dispatch: DispatchService) {}

  @ApiOperation({
    summary: 'Look for a driver again after "no drivers"',
    description:
      'Only for the rider who booked, while the ride is REQUESTED with dispatch_status NO_DRIVERS (409 otherwise). ' +
      'A new search starts from the nearest driver.',
  })
  @Idempotent()
  @Audit('DISPATCH_RETRIED', 'rides')
  @Post(':id/dispatch/retry')
  @HttpCode(HttpStatus.OK)
  retry(@CurrentUserId() userId: number, @Param('id', ParseIntPipe) rideId: number) {
    return this.dispatch.retry(userId, rideId);
  }
}

/** The dispatch inspector for the ops console: who was offered what, and what they answered. */
@ApiTags('Support Domain')
@Roles(Role.ADMIN, Role.SUPPORT)
@Controller('dispatch')
export class DispatchInspectorController {
  constructor(private readonly dispatch: DispatchService) {}

  @ApiOperation({
    summary: 'Dispatch offers, newest first (Support / Admin)',
    description: 'For the next page, pass meta.nextCursor as cursor.',
  })
  @Get('attempts')
  attempts(@Query() query: AttemptsQueryDto) {
    return this.dispatch.attempts(query);
  }

  @ApiOperation({
    summary: "One ride's dispatch: its state and every offer made, oldest first (Support / Admin)",
  })
  @Get('rides/:rideId')
  ride(@Param('rideId', ParseIntPipe) rideId: number) {
    return this.dispatch.rideDispatch(rideId);
  }
}
