import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ApiPagination } from '../../common/dto/page.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import { CreateRideDto } from './dto/create-ride.dto.js';
import { FindRidesQueryDto } from './dto/find-rides-query.dto.js';
import { QuoteQueryDto } from './dto/quote-query.dto.js';
import { CancellationView } from './dto/cancellation-view.dto.js';
import { RidesService } from './rides.service.js';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { Idempotent } from '../../common/decorators/idempotency-key.decorator.js';

/** The rider's rides: quote, book, list, view and cancel. */
@ApiTags('Rider Domain')
@Controller()
export class RidesController {
  constructor(private readonly ridesService: RidesService) {}

  @Get('rides/quote')
  @ApiOperation({ summary: 'Calculate upfront fare quote with BRTA legal ceiling rules',
    description:
      'Fare = base + per km + per minute (predicted trip time with traffic), times surge (1.0 to 1.5, labelled), ' +
      'never above the legal ceiling; a shared ride is the solo fare less the share discount. ' +
      'Send origin_lat and origin_lng so surge is measured around your pickup. Add dest_lat and dest_lng and the ' +
      'flood check runs on the route: vehicleTypesOffered lists the vehicle types you can book, and blocked gives the ' +
      'reason for each one that is not (deep water on the route, or a zone rule such as a holiday motorcycle ban).' })
  getQuote(@Query() query: QuoteQueryDto) {
    if ((query.origin_lat === undefined) !== (query.origin_lng === undefined)) {
      throw new BadRequestException('Send both origin_lat and origin_lng, or neither');
    }
    const pickup =
      query.origin_lat === undefined ? undefined : { lat: query.origin_lat, lng: query.origin_lng! };
    if ((query.dest_lat === undefined) !== (query.dest_lng === undefined)) {
      throw new BadRequestException('Send both dest_lat and dest_lng, or neither');
    }
    if (query.dest_lat !== undefined && pickup === undefined) {
      throw new BadRequestException('Send origin_lat and origin_lng with the drop-off, so the route can be checked');
    }
    const drop = query.dest_lat === undefined ? undefined : { lat: query.dest_lat, lng: query.dest_lng! };
    return this.ridesService.getQuote(query.vehicle_type, query.distance_km, query.is_shared, pickup, drop);
  }

  @Idempotent()
  @Audit('RIDE_BOOKED', 'rides')
  @Post('rides')
  @ApiOperation({
    summary: 'Book a solo or shared ride (Rider)',
    description:
      'Creates a REQUESTED ride and your seat on it, with the fare locked in Tk and a 4-digit pickup PIN ' +
      'to tell the driver. Booking again replaces your own ride that no driver has accepted yet.',
  })
  @ApiHeader({ name: 'x-user-id', description: 'Rider User ID', required: false, example: '3' })
  createRide(@CurrentUser() user: AuthUser, @Body() dto: CreateRideDto) {
    return this.ridesService.createRide(user, dto);
  }

  @Get('rides/my')
  @ApiPagination()
  @ApiOperation({ summary: 'List my rides, newest first (as rider or driver)' })
  @ApiHeader({ name: 'x-user-id', description: 'User ID', required: false, example: '3' })
  findMyRides(@CurrentUser() user: AuthUser, @Query() query: PaginationQueryDto) {
    return this.ridesService.findMyRides(user, query.page, query.limit);
  }

  @Get('rides')
  @Roles(Role.ADMIN, Role.SUPPORT)
  @ApiPagination()
  @ApiOperation({ summary: 'List all platform rides (Support / Admin oversight)' })
  findAllRides(@CurrentUser() user: AuthUser, @Query() query: FindRidesQueryDto) {
    return this.ridesService.findAllRides(user, query.status, query.page, query.limit);
  }

  @Get('rides/:id')
  @ApiOperation({ summary: 'Get one ride (its riders, its driver, or Admin / Support)' })
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.ridesService.findOne(user, id);
  }

  @Idempotent()
  @Audit('PAYMENT_STARTED', 'payment_intents')
  @Post('rides/:id/payment')
  @Roles(Role.RIDER)
  @ApiOperation({
    summary: 'Pay my fare for this ride through bKash (Rider)',
    description:
      'Starts a bKash payment of your locked fare and returns its checkoutUrl. Keep the payment id: after ' +
      'paying, the app calls POST /payments/:id/confirm. The fare is held until your drop-off, then shared ' +
      'between the driver and the platform; the driver collects no cash. Cancel before pickup and it comes back.',
  })
  startPayment(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.ridesService.startPayment(user, id);
  }

  @Get('rides/:id/cancel-fee')
  @Roles(Role.RIDER)
  @ApiOperation({
    summary: 'What cancelling my seat would cost right now (Rider)',
    description:
      'Cancelling is free for 2 minutes after a driver accepted, while no driver has accepted, or when the ' +
      "driver's arrival time grew by 5 minutes or more. After that a fee goes to the driver. This changes " +
      'nothing: the rider app calls it to warn before cancelling. 404 when the ride does not exist or the rider ' +
      'is not on it (the same answer, so ride ids do not leak); 409 when the seat or ride is already closed.',
  })
  @ApiOkResponse({ type: CancellationView })
  cancelFee(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.ridesService.cancelFeeQuote(user, id);
  }

  @Audit('RIDE_CANCELLED', 'rides')
  @Post('rides/:id/cancel')
  @ApiOperation({
    summary: 'Cancel: a rider cancels their seat before pickup; the driver cancels the whole ride',
    description:
      'The response is the ride plus `cancellation`: whether a fee was charged, how much (Tk), and why or why ' +
      'not. A rider who cancels after the free window pays a fee to the driver: taken from a bKash payment ' +
      '(the rest is refunded) or collected with their next cash fare. A driver cancelling costs the rider ' +
      'nothing and is counted as a driver metric, not a strike.',
  })
  @ApiHeader({ name: 'x-user-id', description: 'Rider or Driver ID', required: false, example: '3' })
  cancelRide(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.ridesService.cancelRide(user, id);
  }

}
