import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ApiPagination } from '../../common/dto/page.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { CreateZoneRuleDto } from './dto/create-zone-rule.dto.js';
import { UpdateZoneRuleDto } from './dto/update-zone-rule.dto.js';
import { ZoneRulesQueryDto } from './dto/zone-rules-query.dto.js';
import { ZoneRulesService } from './zone-rules.service.js';

/** Zone rules (S12, README §15): where a vehicle type is not offered, and until when. */
@ApiTags('Zone rules')
@Controller('zone-rules')
export class ZoneRulesController {
  constructor(private readonly zoneRules: ZoneRulesService) {}

  @Public()
  @Get('active')
  @ApiOperation({
    summary: 'Zones in force now, for the map (no login)',
    description:
      'Every zone rule that applies right now: its kind, banned vehicle types, area (circle or polygon), end time and ' +
      'the reason to show riders. Expired and removed rules never appear; no staff details.',
  })
  active() {
    return this.zoneRules.listActivePublic();
  }

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Audit('ZONE_RULE_CREATED', 'zone_rules')
  @Post()
  @ApiOperation({
    summary: 'Create a zone rule (Admin / Support)',
    description:
      'DIRECTIVE: a regulatory ban such as motorcycles on a holiday (vehicle_types and ends_at required). DEEP_WATER: a ' +
      'confirmed flooded spot (bans BIKE and ends after 3 hours unless told otherwise). The area is a circle ' +
      '(center_lat, center_lng, radius_m) or a polygon.',
  })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreateZoneRuleDto) {
    return this.zoneRules.create(actor, dto);
  }

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Get()
  @ApiPagination()
  @ApiOperation({
    summary: 'List zone rules, newest first (Admin / Support)',
    description: 'active=true: in force now. active=false: expired, removed or not started. kind filters DIRECTIVE or DEEP_WATER.',
  })
  list(@Query() query: ZoneRulesQueryDto) {
    return this.zoneRules.list(query);
  }

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Get(':id')
  @ApiOperation({ summary: 'Get one zone rule, removed ones too (Admin / Support)' })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.zoneRules.findOne(id);
  }

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Audit('ZONE_RULE_UPDATED', 'zone_rules')
  @Patch(':id')
  @ApiOperation({
    summary: 'Change the vehicle types, window or reason of a zone rule (Admin / Support)',
    description: 'The kind and the area are fixed. A removed rule returns 409.',
  })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateZoneRuleDto) {
    return this.zoneRules.update(id, dto);
  }

  @Roles(Role.ADMIN, Role.SUPPORT)
  @Audit('ZONE_RULE_REMOVED', 'zone_rules')
  @Delete(':id')
  @ApiOperation({
    summary: 'Remove a zone rule (Admin / Support)',
    description: 'Soft removal: the rule stops applying at once and stays in the list for the record.',
  })
  remove(@CurrentUser() actor: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.zoneRules.remove(actor, id);
  }
}
