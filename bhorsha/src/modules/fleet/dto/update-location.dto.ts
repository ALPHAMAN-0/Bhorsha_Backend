import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsNumber, IsOptional, Max, Min } from 'class-validator';

export class UpdateLocationDto {
  @ApiProperty({ example: 23.7806 })
  @IsNumber({}, { message: 'lat must be a number' })
  @Min(-90)
  @Max(90)
  lat: number;

  @ApiProperty({ example: 90.407 })
  @IsNumber({}, { message: 'lng must be a number' })
  @Min(-180)
  @Max(180)
  lng: number;

  @ApiPropertyOptional({
    example: 12,
    description: 'GPS accuracy in metres. A reading worse than 50 m is rejected (README §10). Optional.',
  })
  @IsOptional()
  @IsNumber({}, { message: 'accuracyM must be a number' })
  @Min(0)
  @Max(100_000)
  accuracyM?: number;

  @ApiPropertyOptional({
    example: false,
    description: 'True when the phone says the location is mocked: the reading is rejected. Optional.',
  })
  @IsOptional()
  @IsBoolean({ message: 'isMock must be true or false' })
  isMock?: boolean;
}
