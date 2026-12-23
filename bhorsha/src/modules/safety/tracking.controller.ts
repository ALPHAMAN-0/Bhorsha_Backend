import { Controller, Get, Header, HttpException, Ip, Logger, Param, Req, Res } from '@nestjs/common';
import { ApiGoneResponse, ApiNotFoundResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../common/decorators/public.decorator.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { SafetyService, type TrackingView } from './safety.service.js';
import { PAGE_CSP, trackingPage, trackingProblemPage } from './tracking-page.js';

const OPENS_PER_MINUTE = 30;
const MINUTE_MS = 60_000;

/**
 * The live-tracking link of an SOS (R15, FR-TR-5). Public: the emergency contact opens it from the
 * SMS without an account. The secret token is the key, so it shows only what helps find the person
 * (first names, the vehicle, the last position) and stops working after 2 hours. A browser gets a
 * page, an app the same as JSON.
 */
@ApiTags('Safety')
@Controller('track')
export class TrackingController {
  private readonly logger = new Logger(TrackingController.name);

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
      "While they are on the ride: the driver's live position; otherwise where the SOS was sent. " +
      'Plus the ride, its vehicle and the 999 shortcut. A browser (Accept: text/html) gets a page that ' +
      'updates by itself, anything else gets JSON.',
  })
  @ApiNotFoundResponse({ description: 'No such link' })
  @ApiGoneResponse({ description: 'The link has expired (2 hours after the SOS)' })
  async track(
    @Param('token') token: string,
    @Ip() ip: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TrackingView | string> {
    const view = async () => {
      this.limiter.enforce(`track:${ip}`, OPENS_PER_MINUTE, MINUTE_MS, 'Too many requests: wait a minute');
      return this.safety.track(token);
    };
    res.vary('Accept');
    if (req.accepts(['json', 'html']) !== 'html') {
      return view();
    }
    // TransformInterceptor sends an HTML answer as it is.
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP, 'X-Robots-Tag': 'noindex' });
    try {
      return trackingPage(await view());
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 500;
      if (status >= 500) {
        this.logger.error('An SOS tracking page failed', error instanceof Error ? error.stack : String(error));
      }
      res.status(status);
      return trackingProblemPage(status);
    }
  }
}
