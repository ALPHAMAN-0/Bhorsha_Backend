import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';

/** Body of POST /payments/:id/refund (Support and Admin). */
export class RefundPaymentDto {
  @ApiProperty({ example: 50, description: 'Tk to give back, at most what is left of the payment' })
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'amountTk must be a Tk amount with at most 2 decimals' })
  @Min(0.01)
  @Max(100_000)
  amountTk: number;

  @ApiProperty({ example: 'Overcharged: the driver took a longer route (case 12)' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 300)
  reason: string;

  @ApiPropertyOptional({ example: 12, description: 'The support case this refund settles' })
  @IsOptional()
  @IsInt()
  @Min(1)
  caseId?: number;
}
