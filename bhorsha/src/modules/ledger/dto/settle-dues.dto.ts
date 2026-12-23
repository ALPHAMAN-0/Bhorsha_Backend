import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { ReturnTo } from '../payments.service.js';

/** Body of POST /drivers/me/dues/settle. */
export class SettleDuesDto {
  @ApiPropertyOptional({
    example: 500,
    description: 'Tk to pay now; leave out to pay everything you owe',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'amountTk must be a Tk amount with at most 2 decimals' })
  @Min(1)
  @Max(100_000)
  amountTk?: number;

  @ApiPropertyOptional({
    enum: ReturnTo,
    description: 'The app the checkout sends you back to: DRIVER_APP or WEB (the default)',
  })
  @IsOptional()
  @IsEnum(ReturnTo)
  returnTo?: ReturnTo;
}
