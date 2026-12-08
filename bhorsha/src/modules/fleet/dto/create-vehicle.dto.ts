import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, Matches } from 'class-validator';
import { VehicleType } from '../vehicle-type.js';

/**
 * Words of the area with one space between them: "DHAKA  METRO-..." or "DHAKA METRO -..." would
 * be the same plate to a person, but a different value to the unique index on reg_no.
 */
export const REG_NO_PATTERN = /^[A-Z]+(?: [A-Z]+)*-[A-Z]{1,3} \d{2}-\d{4}$/;
export const REG_NO_MESSAGE = 'regNo must look like DHAKA METRO-GA 11-2345';

export class CreateVehicleDto {
  @ApiProperty({ enum: VehicleType, example: 'CAR' })
  @IsEnum(VehicleType, { message: 'type must be BIKE, CAR or CNG' })
  type: VehicleType;

  // Not a seed vehicle's number (DHAKA METRO-GA 11-2345 is Karim's car), so the example works once.
  @ApiProperty({ example: 'DHAKA METRO-GA 15-6789' })
  @Matches(REG_NO_PATTERN, { message: REG_NO_MESSAGE })
  regNo: string;
}