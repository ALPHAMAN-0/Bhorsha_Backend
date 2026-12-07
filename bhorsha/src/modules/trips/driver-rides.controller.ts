import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { ApiDriverDomain } from '../../common/decorators/api-driver-domain.decorator.js';
import { CurrentUserId } from '../../common/decorators/current-user-id.decorator.js';
import { DriverRidesService } from './driver-rides.service.js';
import { PickupDto } from './dto/pickup.dto.js';
import { RecordChangeDto } from './dto/record-change.dto.js';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { Idempotent } from '../../common/decorators/idempotency-key.decorator.js';

@ApiDriverDomain()
@Controller('rides')
export class DriverRidesController {
  constructor(private readonly driverRidesService: DriverRidesService) {}

  @ApiOperation({ summary: 'List open ride requests I can accept' })
  @Get('open')
  findOpen(@CurrentUserId() userId: number) {
    return this.driverRidesService.findOpen(userId);
  }

  @ApiOperation({ summary: 'Accept a ride request' })
  @Idempotent()
  @Audit('RIDE_ACCEPTED', 'rides')
  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  accept(
    @CurrentUserId() userId: number,
    @Param('id', ParseIntPipe) rideId: number,
  ) {
    return this.driverRidesService.accept(userId, rideId);
  }

  @ApiOperation({ summary: 'Tell the rider I have arrived' })
  @Audit('RIDE_ARRIVED', 'rides')
  @Post(':id/arrive')
  @HttpCode(HttpStatus.OK)
  arrive(
    @CurrentUserId() userId: number,
    @Param('id', ParseIntPipe) rideId: number,
  ) {
    return this.driverRidesService.arrive(userId, rideId);
  }

  @ApiOperation({ summary: 'Pick up a passenger with their 4-digit PIN' })
  @Audit('PASSENGER_PICKED_UP', 'ride_passengers')
  @Post(':id/passengers/:pid/pickup')
  @HttpCode(HttpStatus.OK)
  pickup(
    @CurrentUserId() userId: number,
    @Param('id', ParseIntPipe) rideId: number,
    @Param('pid', ParseIntPipe) passengerId: number,
    @Body() dto: PickupDto,
  ) {
    return this.driverRidesService.pickup(userId, rideId, passengerId, dto.pin);
  }

  @ApiOperation({
    summary: 'Drop off a passenger',
    description:
      'Settles the fare in the ledger in the same transaction. payment.cashToCollectTk is what to take ' +
      'from the rider in cash: the fare, minus their ride credit, plus any unpaid cancellation fees.',
  })
  @Audit('PASSENGER_DROPPED_OFF', 'ride_passengers')
  @Post(':id/passengers/:pid/dropoff')
  @HttpCode(HttpStatus.OK)
  dropoff(
    @CurrentUserId() userId: number,
    @Param('id', ParseIntPipe) rideId: number,
    @Param('pid', ParseIntPipe) passengerId: number,
  ) {
    return this.driverRidesService.dropoff(userId, rideId, passengerId);
  }

  @ApiOperation({
    summary:
      "Record change I could not give after a cash fare (it becomes the rider's ride credit)",
    description:
      'Within 30 minutes of the drop-off, once per seat. The change is added to your dues and to the ' +
      "rider's ride credit, which pays part of their next cash fare (README §14, FR-PA-2).",
  })
  @Idempotent()
  @Audit('CHANGE_RECORDED', 'ride_passengers')
  @Post(':id/passengers/:pid/change')
  @HttpCode(HttpStatus.OK)
  recordChange(
    @CurrentUserId() userId: number,
    @Param('id', ParseIntPipe) rideId: number,
    @Param('pid', ParseIntPipe) passengerId: number,
    @Body() dto: RecordChangeDto,
  ) {
    return this.driverRidesService.recordChange(
      userId,
      rideId,
      passengerId,
      dto.changeTk,
    );
  }

  @ApiOperation({
    summary:
      'Mark a rider who did not come as a no-show (after 5 minutes at the pickup)',
  })
  @Audit('PASSENGER_NO_SHOW', 'ride_passengers')
  @Post(':id/passengers/:pid/no-show')
  @HttpCode(HttpStatus.OK)
  noShow(
    @CurrentUserId() userId: number,
    @Param('id', ParseIntPipe) rideId: number,
    @Param('pid', ParseIntPipe) passengerId: number,
  ) {
    return this.driverRidesService.noShow(userId, rideId, passengerId);
  }
}
