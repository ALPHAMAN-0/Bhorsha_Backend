import { Controller, Get, Header, Ip, Param } from '@nestjs/common';
import { ApiGoneResponse, ApiNotFoundResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { SafetyService } from './safety.service.js';

const OPENS_PER_MINUTE = 30;
const MINUTE_MS = 60_000;

/**
 * The live-tracking page of an SOS (R15, FR-TR-5). Public: the emergency contact opens the link from
 * the SMS without an account. The secret token is the key, so the page shows only what helps find
 * the person (first names, the vehicle, the last position) and stops working after 2 hours.
 */
@ApiTags('Safety')
@Controller('track')
export class TrackingController {
  constructor(
    private readonly safety: SafetyService,
    private readonly limiter: RateLimiter,
  ) {}

  @Public()
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({
    summary: 'Where the person who sent an SOS is now (the link in the SMS)',
    description:
      "While the ride is under way: the driver's live position; otherwise where the SOS was sent. " +
      'Plus the ride, its vehicle and the 999 shortcut.',
  })
  @ApiNotFoundResponse({ description: 'No such link' })
  @ApiGoneResponse({ description: 'The link has expired (2 hours after the SOS)' })
  track(@Param('token') token: string, @Ip() ip: string) {
    this.limiter.enforce(`track:${ip}`, OPENS_PER_MINUTE, MINUTE_MS, 'Too many requests: wait a minute');
    return this.safety.track(token);
  }
}
