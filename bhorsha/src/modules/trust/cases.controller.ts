import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CasesService } from './cases.service.js';
import type { AuthRequest } from '../../common/guards/support-auth.js';
import { principal, officer } from '../../common/guards/support-auth.js';
import { auditContext } from './request-context.js';
import { ApiPagination, LIMIT_QUERY } from '../../common/dto/page.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { CASE_STATUS_QUERY, CREATE_CASE_BODY, UPDATE_CASE_BODY, UPDATE_CASE_EXAMPLES } from './api-docs.js';
@ApiTags('Support Domain')
@Controller('cases')
export class CasesController {
 constructor(private readonly service:CasesService){}
 @ApiOperation({ summary: 'Open a support case (any logged-in user)', description: 'OVERCHARGE needs amountClaimedTk; the other types must leave it out.' })
 @ApiBody({ schema: CREATE_CASE_BODY })
 @Post() create(@Req() req:AuthRequest,@Body() body:Record<string,unknown>){const u=principal(req);return this.service.create(u,auditContext(req,u),body);}
 @ApiOperation({ summary: 'Case queue, newest first (Support / Admin)' })
 @ApiQuery(CASE_STATUS_QUERY)
 @ApiQuery(LIMIT_QUERY)
 @Get() list(@Req() req:AuthRequest,@Query() query:Record<string,unknown>){officer(principal(req));return this.service.list(query);}
 // Before :id, which would read "my" as an id.
 @ApiOperation({ summary: 'The cases I reported, newest first (any logged-in user)', description: 'evidence_count says how many files each case has.' })
 @ApiPagination()
 @Get('my') mine(@Req() req:AuthRequest,@Query() q:PaginationQueryDto){return this.service.listMine(principal(req).id,q.page,q.limit);}
 @ApiOperation({ summary: 'One case (its reporter, or Support / Admin)' })
 @Get(':id') one(@Req() req:AuthRequest,@Param('id',ParseIntPipe) id:number){return this.service.one(principal(req),id);}
 @ApiOperation({
  summary: 'What happened in the app around a case (Support / Admin)',
  description:
   "Oldest first: every request about the case's ride by a logged-in user, and what the reporter did in the 24 hours before reporting (not on their other rides). " +
   'Each row says whose it is (party: REPORTER, SUBJECT or OTHER), what they did (action, in plain words) and what they saw (status, error_code, error_message). ' +
   "The reported person's activity outside the ride is not shown, and other people on the ride show with their role, not their name. " +
   'Successful reads (the app checking the ride, for example) only with all=true. ' +
   'With more than limit rows, the newest are kept (the story up to the report) and meta.more is true.',
 })
 @ApiQuery({ name: 'all', required: false, type: Boolean, description: 'true: also the successful reads (GET)' })
 @ApiQuery({ name: 'limit', required: false, type: Number, description: '1 to 500 (default 200)', minimum: 1, maximum: 500, example: 200 })
 @Get(':id/logs') logs(@Req() req:AuthRequest,@Param('id',ParseIntPipe) id:number,@Query() query:Record<string,unknown>){officer(principal(req));return this.service.logs(id,query);}
 @ApiOperation({ summary: 'Assign, review, uphold or dismiss a case (Support / Admin)', description: 'A closed case (UPHELD, DISMISSED, WITHDRAWN) can no longer change: 409.' })
 @ApiBody({ schema: UPDATE_CASE_BODY, examples: UPDATE_CASE_EXAMPLES })
 @Patch(':id') update(@Req() req:AuthRequest,@Param('id',ParseIntPipe) id:number,@Body() body:Record<string,unknown>){const u=principal(req);return this.service.update(u,auditContext(req,u),id,body);}
 @ApiOperation({ summary: 'Withdraw a case (its reporter, or Support / Admin)', description: 'Only an OPEN or UNDER_REVIEW case; the case becomes WITHDRAWN.' })
 @Delete(':id') withdraw(@Req() req:AuthRequest,@Param('id',ParseIntPipe) id:number){const u=principal(req);return this.service.withdraw(u,auditContext(req,u),id);}
}
