import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsLatitude, IsLongitude, IsNumber, IsOptional, IsPositive, Max } from 'class-validator';
import { VehicleType } from '../../fleet/vehicle-type.js';

/** The longest trip a booking or quote may name: Dhaka city scope. */
export const MAX_DISTANCE_KM = 100;

/** Query of GET /rides/quote. Every field is optional: by default a 5 km solo CAR trip. */
export class QuoteQueryDto {
  @ApiPropertyOptional({ enum: VehicleType, default: VehicleType.CAR })
  @IsOptional()
  @IsEnum(VehicleType, { message: 'vehicle_type must be BIKE, CAR or CNG' })
  vehicle_type: VehicleType = VehicleType.CAR;

  @ApiPropertyOptional({ type: Number, example: 5, default: 5, description: 'Trip distance in km (up to 100)' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'distance_km must be a number' })
  @IsPositive({ message: 'distance_km must be above 0' })
  @Max(MAX_DISTANCE_KM, { message: `distance_km must be at most ${MAX_DISTANCE_KM} km` })
  distance_km: number = 5;

  @ApiPropertyOptional({
    type: Boolean,
    example: false,
    default: false,
    description: 'Share the ride with other riders (CAR or CNG only; a BIKE is never shared)',
  })
  @IsOptional()
  // true/1 and false/0 become booleans; anything else stays as sent, so @IsBoolean refuses it (400).
  @Transform(({ value }) =>
    value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : value,
  )
  @IsBoolean({ message: 'is_shared must be true or false' })
  is_shared: boolean = false;

  @ApiPropertyOptional({
    type: Number,
    example: 23.7465,
    description: 'Pickup latitude: surge is measured around the pickup. Send both origin_lat and origin_lng, or neither (then the whole city counts)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  origin_lat?: number;

  @ApiPropertyOptional({ type: Number, example: 90.376, description: 'Pickup longitude (see origin_lat)' })
  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  origin_lng?: number;

  @ApiPropertyOptional({
    type: Number,
    example: 23.7782,
    description:
      'Drop-off latitude. With the pickup, the flood check runs and the quote says which vehicle types are offered. ' +
      'Send both dest_lat and dest_lng, or neither',
  })
  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  dest_lat?: number;

  @ApiPropertyOptional({ type: Number, example: 90.4182, description: 'Drop-off longitude (see dest_lat)' })
  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  dest_lng?: number;
}
