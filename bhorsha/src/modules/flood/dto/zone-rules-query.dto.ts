import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto.js';
import { ZoneRuleKind } from '../zone-rule.js';

/** Query of GET /zone-rules. */
export class ZoneRulesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    type: Boolean,
    description: 'true: only rules in force now. false: only those expired, removed or not started yet',
  })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : value))
  @IsBoolean({ message: 'active must be true or false' })
  active?: boolean;

  @ApiPropertyOptional({ enum: ZoneRuleKind })
  @IsOptional()
  @IsEnum(ZoneRuleKind, { message: 'kind must be DIRECTIVE or DEEP_WATER' })
  kind?: ZoneRuleKind;
}
