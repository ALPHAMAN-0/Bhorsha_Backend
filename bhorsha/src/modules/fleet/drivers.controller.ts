import { Body, Controller, Get, Patch, Put } from '@nestjs/common';
import { ApiOperation, ApiTooManyRequestsResponse } from '@nestjs/swagger';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { ApiDriverDomain } from '../../common/decorators/api-driver-domain.decorator.js';
import { CurrentUserId } from '../../common/decorators/current-user-id.decorator.js';
import { DriversService } from './drivers.service.js';
import { UpdateLocationDto } from './dto/update-location.dto.js';
import { UpdateStatusDto } from './dto/update-status.dto.js';
import { Audit } from '../../common/decorators/audit.decorator.js';

@ApiDriverDomain()
@Controller('drivers')
export class DriversController {
  constructor(
    private readonly driversService: DriversService,
    private readonly limiter: RateLimiter,
  ) {}

  @ApiOperation({ summary: 'Get my driver profile' })
  @Get('me')
  findMe(@CurrentUserId() userId: number) {
    return this.driversService.findMe(userId);
  }

  @ApiOperation({ summary: 'Go online or offline' })
  @Audit('DRIVER_STATUS_CHANGED', 'driver_profiles')
  @Patch('me/status')
  updateStatus(
    @CurrentUserId() userId: number,
    @Body() dto: UpdateStatusDto,
  ) {
    return this.driversService.updateStatus(userId, dto);
  }

  @ApiOperation({
    summary: 'Update my current location',
    description: 'At most one update per second per driver: a faster one gets 429 with a Retry-After header.',
  })
  @ApiTooManyRequestsResponse({ description: 'More than one update in a second: wait for Retry-After seconds' })
  // Not audited: drivers send their location every few seconds, and location
  // history has its own 90-day limit (README NFR-08).
  @Put('me/location')
  async updateLocation(
    @CurrentUserId() userId: number,
    @Body() dto: UpdateLocationDto,
  ) {
    this.limiter.enforce(`location:${userId}`, 1, 1_000, 'Locations can be sent once a second: slow down');
    return this.driversService.updateLocation(userId, dto);
  }
}