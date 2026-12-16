import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** POST /rides/:id/breakdown: where the vehicle stopped, from the driver's GPS (R13). */
export class BreakdownDto {
  @ApiProperty({ example: 23.7915, description: 'Where the vehicle broke down' })
  @IsNumber({}, { message: 'lat must be a number' })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 90.4078 })
  @IsNumber({}, { message: 'lng must be a number' })
  @IsLongitude()
  lng: number;

  @ApiPropertyOptional({ example: 'Engine overheated', description: 'Shown to the riders and the next driver' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Matches(/^[^<>]*$/, { message: 'note must be plain text (no < or >)' })
  note?: string;
}
