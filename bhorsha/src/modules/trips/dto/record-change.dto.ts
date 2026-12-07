import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, Max, Min } from 'class-validator';

/** POST /rides/:id/passengers/:pid/change: the change the driver couldn't give, in Tk. */
export class RecordChangeDto {
  @ApiProperty({
    example: 40,
    description:
      'Change owed to the rider in Tk (up to 2 decimals). It becomes their ride credit.',
  })
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'changeTk must be a Tk amount with at most 2 decimals' },
  )
  @Min(0.01)
  @Max(100_000)
  changeTk: number;
}
