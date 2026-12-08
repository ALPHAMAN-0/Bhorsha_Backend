import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto.js';
import { VehicleType } from '../../fleet/vehicle-type.js';

/** Query of GET /fare-rules/history: every version of the fare rules, optionally for one vehicle type. */
export class FareRuleHistoryQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: VehicleType, description: 'Only the versions of this vehicle type' })
  @IsOptional()
  @IsEnum(VehicleType, { message: 'vehicleType must be BIKE, CAR or CNG' })
  vehicleType?: VehicleType;
}
