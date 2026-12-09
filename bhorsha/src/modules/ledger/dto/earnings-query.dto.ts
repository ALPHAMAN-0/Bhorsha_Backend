import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';
import { LedgerQueryDto } from './ledger-query.dto.js';

/** GET /drivers/me/earnings: entry paging, and the period of the ride totals. */
export class EarningsQueryDto extends LedgerQueryDto {
  @ApiPropertyOptional({
    description: 'Start of the period for rideEarnings (inclusive, ISO 8601). Leave out for everything so far.',
    example: '2026-12-01T00:00:00Z',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'End of the period for rideEarnings (exclusive, ISO 8601). Leave out for now.',
    example: '2027-01-01T00:00:00Z',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}
