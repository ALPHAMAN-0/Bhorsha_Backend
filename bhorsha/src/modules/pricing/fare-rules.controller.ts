import { Body, Controller, Get, Param, ParseIntPipe, Patch, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { ApiPagination } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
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
  @ApiOperation({ summary: 'The fare rule for each vehicle type (Admin)' })
  list(@Query() query: PaginationQueryDto) {
    return this.fareRules.list(query);
  }

  @Audit('FARE_RULE_UPDATED', 'fare_rules')
  @Patch(':id')
  @ApiOperation({
    summary: 'Change a fare rule (Admin)',
    description:
      'Only baseTk, perKmTk and shareDiscountPercent can change (amounts in Tk, up to 2 decimals). Rates above the legal ceiling return 409.',
  })
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFareRuleDto,
  ) {
    return this.fareRules.update(actor, id, dto);
  }
}
