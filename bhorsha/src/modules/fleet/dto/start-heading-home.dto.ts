import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** POST /drivers/me/heading-home: where the driver is going. */
export class StartHeadingHomeDto {
  @ApiProperty({ example: 23.8103 })
  @IsNumber({ maxDecimalPlaces: 6 }, { message: 'lat must be a number with at most 6 decimals' })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 90.4125 })
  @IsNumber({ maxDecimalPlaces: 6 }, { message: 'lng must be a number with at most 6 decimals' })
  @IsLongitude()
  lng: number;

  @ApiPropertyOptional({ example: 'Home, Mirpur 10', description: 'Shown back to the driver only' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  label?: string;
}
