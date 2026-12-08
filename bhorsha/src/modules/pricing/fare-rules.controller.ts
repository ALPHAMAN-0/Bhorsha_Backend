import { Body, Controller, Get, Param, ParseIntPipe, Patch, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { ApiPagination } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { FareRuleHistoryQueryDto } from './dto/fare-rule-history-query.dto.js';
import { UpdateFareRuleDto } from './dto/update-fare-rule.dto.js';
import { FareRulesService } from './fare-rules.service.js';
import { Audit } from '../../common/decorators/audit.decorator.js';

@ApiTags('Fare rules')
@Roles(Role.ADMIN)
@Controller('fare-rules')
export class FareRulesController {
  constructor(private readonly fareRules: FareRulesService) {}

  @Get()
  @ApiPagination()
  @ApiOperation({ summary: 'The current fare rule for each vehicle type (Admin)' })
  list(@Query() query: PaginationQueryDto) {
    return this.fareRules.list(query);
  }

  @Get('history')
  @ApiPagination()
  @ApiOperation({
    summary: 'Every version of the fare rules, newest first (Admin)',
    description:
      'Each admin change closes the current rule (effectiveTo) and starts a new one (effectiveFrom). ' +
      'Send vehicleType to see one type. A booking\'s pricing_snapshot.fareRuleId points at the version it used.',
  })
  history(@Query() query: FareRuleHistoryQueryDto) {
    return this.fareRules.history(query);
  }

  @Audit('FARE_RULE_UPDATED', 'fare_rules')
  @Patch(':id')
  @ApiOperation({
    summary: 'Change a fare rule (Admin)',
    description:
      'Only baseTk, perKmTk, perMinTk and shareDiscountPercent can change (amounts in Tk, up to 2 decimals). The change closes the current rule and starts a new version, so the response has a new id; an older id returns 409. Rates above the legal ceiling return 409.',
  })
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFareRuleDto,
  ) {
    return this.fareRules.update(actor, id, dto);
  }
}
