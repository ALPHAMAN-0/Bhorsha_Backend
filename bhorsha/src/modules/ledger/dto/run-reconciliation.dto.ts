import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, Matches } from 'class-validator';

/** Body of POST /payments/reconciliations (Admin). */
export class RunReconciliationDto {
  @ApiPropertyOptional({
    example: '2026-12-06',
    description: 'The Dhaka calendar day to check (YYYY-MM-DD, at most 2 years back); leave out for yesterday',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be a day like 2026-12-06' })
  @IsDateString({ strict: true }, { message: 'date must be a day like 2026-12-06' })
  date?: string;
}
