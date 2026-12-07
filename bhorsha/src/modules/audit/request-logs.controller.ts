import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { RequestLogsService } from './request-logs.service.js';
import type { AuthRequest } from '../../common/guards/support-auth.js';
import { officer, principal } from '../../common/guards/support-auth.js';
import { LIMIT_QUERY } from '../../common/dto/page.js';
@ApiTags('Support Domain')
@Controller('request-logs')
export class RequestLogsController {
 constructor(private readonly service: RequestLogsService) {}
 @ApiOperation({
  summary: 'Every API request, newest first (Support / Admin)',
  description:
   'One row per request: who, what they did (action, in plain words), which ride, the status, and the error the client was shown. ' +
   'Bodies, query strings and headers are never stored. A user who reports an error can quote the reference code of the error answer ' +
   '(meta.requestId); pass it, or its first 8 or more characters, as requestId. For a case, GET /cases/:id/logs is easier. ' +
   'For the next page, pass the smallest id you got as cursor. The IP address and app (user agent) are shown to admins only, ' +
   'and every lookup is written to the audit trail (VIEW_REQUEST_LOGS, with the filters used).',
 })
 @ApiQuery({ name: 'requestId', required: false, type: String, description: 'A request ID, or its first 8 or more characters', example: '1b560729' })
 @ApiQuery({ name: 'userId', required: false, type: Number, description: 'Who made the request' })
 @ApiQuery({ name: 'rideId', required: false, type: Number, description: 'Requests about this ride' })
 @ApiQuery({ name: 'errors', required: false, type: Boolean, description: 'true: only failed requests (status 400 and above)' })
 @ApiQuery({ name: 'from', required: false, type: String, description: 'ISO date or date-time, inclusive', example: '2026-12-01' })
 @ApiQuery({ name: 'to', required: false, type: String, description: 'ISO date or date-time, inclusive' })
 @ApiQuery({ name: 'cursor', required: false, type: String, description: 'Only rows with a smaller id' })
 @ApiQuery(LIMIT_QUERY)
 @Get() list(@Req() req: AuthRequest, @Query() q: Record<string, unknown>) {
  const me = principal(req);
  officer(me);
  return this.service.list(q, { ...me, requestId: req.requestId });
 }
}
