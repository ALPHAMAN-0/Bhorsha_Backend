import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Idempotent } from '../../common/decorators/idempotency-key.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ApiPagination } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { RateLimiter } from '../../common/rate-limit/rate-limiter.js';
import { Role } from '../identity/entities/user.entity.js';
import {
  CreateFloodReportDto,
  FloodReportsQueryDto,
  NearbyFloodReportsQueryDto,
  RemoveFloodReportDto,
  VoteFloodReportDto,
} from './dto/flood-report.dto.js';
import { FloodReportsService } from './flood-reports.service.js';

const HOUR_MS = 3_600_000;
const REPORTS_PER_HOUR = 5;
const VOTES_PER_HOUR = 30;

/** Flood reports and votes (R11, FR-FL-1/3, README §15 "Confirmation rule"). */
@ApiTags('Flood reports')
@Controller('flood-reports')
export class FloodReportsController {
  constructor(
    private readonly reports: FloodReportsService,
    private readonly limiter: RateLimiter,
  ) {}

  @Roles(Role.RIDER, Role.DRIVER)
  @Idempotent()
  @Audit('FLOOD_REPORTED', 'flood_reports')
  @Post()
  @ApiOperation({
    summary: 'Report deep water where you are (Rider / Driver)',
    description:
      'Sent with the phone GPS position. It blocks bikes on routes passing within 50 m once 3 people confirm it (you ' +
      'count as the first, denials subtract), or at once when a trusted driver reports it (no active strikes, 100+ ' +
      'trips). It expires after 3 hours. 409 when a live report is within 100 m: confirm that one instead. 5 an hour.',
  })
  report(@CurrentUser() user: AuthUser, @Body() dto: CreateFloodReportDto) {
    this.limiter.enforce(`flood-report:${user.id}`, REPORTS_PER_HOUR, HOUR_MS, 'At most 5 flood reports an hour: try again later');
    return this.reports.report(user, dto);
  }

  @Roles(Role.RIDER, Role.DRIVER, Role.ADMIN, Role.SUPPORT)
  @Get('nearby')
  @ApiOperation({
    summary: 'Live flood reports near a point, nearest first',
    description:
      'Confirmed or not, with the net confirmations, whether voting is still open (the first 60 minutes), the ' +
      "caller's own vote and the distance. No reporter details.",
  })
  nearby(@CurrentUser() user: AuthUser, @Query() query: NearbyFloodReportsQueryDto) {
    return this.reports.nearby(user, query);
  }

  @Roles(Role.RIDER, Role.DRIVER)
  @Audit('FLOOD_VOTED', 'flood_votes')
  @Post(':id/votes')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Confirm or deny a flood report (Rider / Driver)',
    description:
      'One vote per person, from within 500 m of the water (403 beyond), in the report\'s first 60 minutes (409 ' +
      'after). Not on your own report. Answers the report with the new count.',
  })
  vote(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: VoteFloodReportDto) {
    this.limiter.enforce(`flood-vote:${user.id}`, VOTES_PER_HOUR, HOUR_MS, 'At most 30 flood votes an hour: try again later');
    return this.reports.vote(user, id, dto);
  }

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Get()
  @ApiPagination()
  @ApiOperation({
    summary: 'List flood reports, newest first (Admin / Support)',
    description: 'With the reporter, the vote counts and any removal. active=true: live now; false: expired or removed.',
  })
  list(@Query() query: FloodReportsQueryDto) {
    return this.reports.list(query);
  }

  @Roles(Role.ADMIN)
  @Audit('FLOOD_REPORT_REMOVED', 'flood_reports')
  @Delete(':id')
  @ApiOperation({
    summary: 'Remove a false flood report (Admin)',
    description: 'It stops blocking routes at once and stays in the list with the reason. 409 if already removed.',
  })
  remove(@CurrentUser() actor: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: RemoveFloodReportDto) {
    return this.reports.remove(actor, id, dto);
  }
}
