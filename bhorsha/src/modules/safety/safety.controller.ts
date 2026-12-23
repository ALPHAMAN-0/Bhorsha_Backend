import { Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { Role } from '../identity/entities/user.entity.js';
import { RidesService } from '../trips/rides.service.js';
import { SOS_EXAMPLES, SosLocationDto, TriggerSosDto } from './dto/trigger-sos.dto.js';
import { SafetyService, type SosAlert } from './safety.service.js';
import { Audit } from '../../common/decorators/audit.decorator.js';

/**
 * NFR-07 limits SOS: each one texts the emergency contact and emails the safety inbox. Only alerts
 * that went out count, so nobody is held back while help has not been told.
 */
const SOS_MAX = 5;
const SOS_WINDOW_MS = 10 * 60_000;

const SOS_LIMIT_NOTE = ' After 5 alerts in 10 minutes the next one is 429: help has been told, and 999 is the call to make.';

/** SOS alerts. For an alert about a ride, trips checks that the sender is on it. */
@ApiTags('Rider Domain')
@Controller()
export class SafetyController {
  constructor(
    private readonly ridesService: RidesService,
    private readonly safetyService: SafetyService,
    private readonly limiter: RateLimiter,
  ) {}

  @Audit('SOS_SENT', 'rides')
  @Post('rides/:id/sos')
  @ApiOperation({
    summary: 'Send an SOS for a ride you are on (ops, the safety inbox and your emergency contact)',
    description:
      'Ops sees it live (sos:alert); the safety inbox gets an email; your emergency contact gets an SMS with a ' +
      'live-tracking link (valid 2 hours). The answer has the link, how the SMS went and the 999 shortcut. ' +
      '404 if the ride does not exist, 403 if you are not its driver or one of its riders, ' +
      '503 if neither the email nor the SMS could be sent.' +
      SOS_LIMIT_NOTE,
  })
  @ApiHeader({ name: 'x-user-id', description: 'Passenger User ID', required: false, example: '3' })
  async triggerRideSos(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SosLocationDto,
  ) {
    const ride = await this.ridesService.findOne(user, id);
    return this.limited(user.id, () => this.safetyService.triggerSos(user.id, ride, dto.lat, dto.lng));
  }

  @Audit('SOS_SENT', 'users')
  @Post('sos')
  @ApiOperation({
    summary: 'Send an SOS, with or without a ride (ops, the safety inbox and your emergency contact)',
    description:
      'ride_id is optional. When given, it must be a ride you are on (404 / 403 otherwise). ' +
      'Same alerts as POST /rides/:id/sos. 503 if neither the email nor the SMS could be sent.' +
      SOS_LIMIT_NOTE,
  })
  @ApiBody({ type: TriggerSosDto, examples: SOS_EXAMPLES })
  @ApiHeader({ name: 'x-user-id', description: 'Passenger User ID', required: false, example: '3' })
  async triggerGeneralSos(@CurrentUser() user: AuthUser, @Body() dto: TriggerSosDto) {
    const ride = dto.ride_id ? await this.ridesService.findOne(user, dto.ride_id) : null;
    return this.limited(user.id, () => this.safetyService.triggerSos(user.id, ride, dto.lat, dto.lng));
  }

  @Get('sos')
  @Roles(Role.ADMIN, Role.SUPPORT)
  @ApiOperation({
    summary: 'SOS alerts, newest first (Support, Admin)',
    description:
      'Who sent each alert with their phone number, the ride with its driver and plate at that moment, whether the email and the SMS ' +
      "went out, and the position: the driver's live one while the ride is under way (DRIVER_LIVE), else where the SOS " +
      'was sent (SOS), or null. New ones arrive on the ops socket as sos:alert.',
  })
  list(@Query() query: PaginationQueryDto) {
    return this.safetyService.list(query.page, query.limit);
  }

  private limited(userId: number, send: () => Promise<SosAlert>): Promise<SosAlert> {
    return this.limiter.limitOutcome(
      {
        key: `sos:${userId}`,
        max: SOS_MAX,
        windowMs: SOS_WINDOW_MS,
        message: 'Your SOS has already gone out several times and help has been told. In danger now? Call 999.',
      },
      send,
      (error) => error === null,
    );
  }
}
