import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export const ATTEMPT_STATUSES = ['OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'] as const;

/** Filters and cursor paging of the dispatch inspector (GET /dispatch/attempts). */
export class AttemptsQueryDto {
  @ApiPropertyOptional({ description: 'Only the offers of this ride', example: 41 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rideId?: number;

  @ApiPropertyOptional({ description: 'Only the offers made to this driver (user id)', example: 7 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  driverId?: number;

  @ApiPropertyOptional({ enum: ATTEMPT_STATUSES })
  @IsOptional()
  @IsIn(ATTEMPT_STATUSES)
  status?: (typeof ATTEMPT_STATUSES)[number];

  @ApiPropertyOptional({
    description: 'The id of the last offer you have: the next page starts after it (older). Leave out for the newest.',
    example: 120,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  cursor?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}
