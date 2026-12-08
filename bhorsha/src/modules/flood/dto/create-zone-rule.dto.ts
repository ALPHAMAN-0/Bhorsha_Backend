import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { IsOffsetDateTime } from './offset-date-time.js';
import { VehicleType } from '../../fleet/vehicle-type.js';
import { ZoneRuleKind } from '../zone-rule.js';

/** One corner of a polygon. */
export class PolygonPointDto {
  @ApiProperty({ example: 23.7465 })
  @IsNumber()
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 90.376 })
  @IsNumber()
  @IsLongitude()
  lng: number;
}

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/**
 * POST /zone-rules. The area is a circle (center_lat, center_lng, radius_m) or a polygon, exactly one
 * (the service refuses both or neither with 400).
 */
export class CreateZoneRuleDto {
  @ApiProperty({ enum: ZoneRuleKind, description: 'DIRECTIVE (regulatory rule) or DEEP_WATER (confirmed flooded spot)' })
  @IsEnum(ZoneRuleKind, { message: 'kind must be DIRECTIVE or DEEP_WATER' })
  kind: ZoneRuleKind;

  @ApiPropertyOptional({
    enum: VehicleType,
    isArray: true,
    example: ['BIKE'],
    description: 'Vehicle types the zone bans. Required for DIRECTIVE; DEEP_WATER bans BIKE when left out',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsEnum(VehicleType, { each: true, message: 'vehicle_types must be BIKE, CAR or CNG' })
  vehicle_types?: VehicleType[];

  @ApiPropertyOptional({ example: 23.7465, description: 'Circle center latitude' })
  @IsOptional()
  @IsNumber()
  @IsLatitude()
  center_lat?: number;

  @ApiPropertyOptional({ example: 90.376, description: 'Circle center longitude' })
  @IsOptional()
  @IsNumber()
  @IsLongitude()
  center_lng?: number;

  @ApiPropertyOptional({ example: 150, description: 'Circle radius in metres (1 to 50000)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50000)
  radius_m?: number;

  @ApiPropertyOptional({
    type: [PolygonPointDto],
    description: 'A simple polygon instead of a circle: 3 to 50 corners, in order',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PolygonPointDto)
  polygon?: PolygonPointDto[];

  @ApiPropertyOptional({ example: '2026-12-08T04:00:00Z', description: 'When the rule starts (default: now). Needs an offset: Z or +hh:mm' })
  @IsOptional()
  @IsOffsetDateTime()
  starts_at?: string;

  @ApiPropertyOptional({
    example: '2026-12-08T07:00:00Z',
    description: 'When the rule ends. Required for DIRECTIVE; DEEP_WATER lasts 3 hours from the start by default',
  })
  @IsOptional()
  @IsOffsetDateTime()
  ends_at?: string;

  @ApiProperty({ example: 'Waterlogged near Moghbazar crossing', description: 'Shown to riders (3 to 300 characters)' })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}
