import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMinSize, ArrayUnique, IsArray, IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { IsOffsetDateTime } from './offset-date-time.js';
import { VehicleType } from '../../fleet/vehicle-type.js';

/** PATCH /zone-rules/:id. The kind and the area are fixed: remove the rule and make a new one. */
export class UpdateZoneRuleDto {
  @ApiPropertyOptional({ enum: VehicleType, isArray: true, example: ['BIKE', 'CNG'] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsEnum(VehicleType, { each: true, message: 'vehicle_types must be BIKE, CAR or CNG' })
  vehicle_types?: VehicleType[];

  @ApiPropertyOptional({ example: '2026-12-08T04:00:00Z' })
  @IsOptional()
  @IsOffsetDateTime()
  starts_at?: string;

  @ApiPropertyOptional({ example: '2026-12-08T09:00:00Z', description: 'Extend the rule, or end it sooner' })
  @IsOptional()
  @IsOffsetDateTime()
  ends_at?: string;

  @ApiPropertyOptional({ example: 'Still waterlogged' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason?: string;
}
