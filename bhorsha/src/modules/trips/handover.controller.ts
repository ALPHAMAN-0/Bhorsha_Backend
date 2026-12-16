import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiConflictResponse, ApiOperation } from '@nestjs/swagger';
import { ApiDriverDomain } from '../../common/decorators/api-driver-domain.decorator.js';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Idempotent } from '../../common/decorators/idempotency-key.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { Role } from '../identity/entities/user.entity.js';
import { BreakdownDto } from './dto/breakdown.dto.js';
import { HandoverService } from './handover.service.js';

const BREAKDOWNS_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** R13 (FR-HO-1..5): a breakdown mid-trip, and the driver who takes the ride over. */
@ApiDriverDomain()
@Controller()
export class HandoverController {
  constructor(
    private readonly handovers: HandoverService,
    private readonly limiter: RateLimiter,
  ) {}

  @Roles(Role.DRIVER)
  @Idempotent()
  @Audit('RIDE_BREAKDOWN_REPORTED', 'rides')
  @Post('rides/:id/breakdown')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'My vehicle broke down: hand the ride over (driver)',
    description:
      'Only on my ride in progress with someone on board. The ride waits for another driver (AWAITING_HANDOVER) ' +
      'and the drivers dispatch would offer a ride here are told (`ride:handover`). Nobody takes over within ' +
      '10 minutes: the ride ends and each passenger on board pays only for what they rode.',
  })
  @ApiConflictResponse({ description: 'Not in progress, or nobody on board' })
  breakdown(@CurrentUser() driver: AuthUser, @Param('id', ParseIntPipe) rideId: number, @Body() dto: BreakdownDto) {
    this.limiter.enforce(
      `breakdown:${driver.id}`,
      BREAKDOWNS_PER_DAY,
      DAY_MS,
      'At most 3 breakdowns a day: call support if your vehicle keeps failing',
    );
    return this.handovers.reportBreakdown(driver.id, rideId, dto);
  }

  @Roles(Role.DRIVER)
  @Get('handovers/open')
  @ApiOperation({
    summary: 'Broken-down rides near me that I can take over (driver)',
    description: 'Only while I am online; the same drivers dispatch would offer a ride there, with a vehicle big enough.',
  })
  open(@CurrentUser() driver: AuthUser) {
    return this.handovers.openNear(driver.id);
  }

  @Roles(Role.DRIVER)
  @Idempotent()
  @Audit('RIDE_HANDOVER_TAKEN', 'rides')
  @Post('rides/:id/handover/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Take over a broken-down ride (driver)',
    description:
      'The first driver to accept wins; the ride continues at the same fares with every passenger. Each fare is ' +
      'split between the drivers by the distance each drove that passenger.',
  })
  @ApiConflictResponse({ description: 'Already taken, ended, my own breakdown, not near or not free, or no vehicle big enough' })
  accept(@CurrentUser() driver: AuthUser, @Param('id', ParseIntPipe) rideId: number) {
    return this.handovers.takeOver(driver.id, rideId);
  }

  @Roles(Role.RIDER, Role.DRIVER, Role.SUPPORT, Role.ADMIN)
  @Get('rides/:id/handover')
  @ApiOperation({
    summary: "The ride's handover: its drivers and where it stands",
    description: 'handover_status NONE, WAITING (with seconds_left), TAKEN or FAILED. For its riders, its drivers and staff.',
  })
  forRide(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) rideId: number) {
    return this.handovers.forRide(user, rideId);
  }
}
