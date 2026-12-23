import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { ApiDriverDomain } from '../../common/decorators/api-driver-domain.decorator.js';
import { CurrentUserId } from '../../common/decorators/current-user-id.decorator.js';
import { CreateRouteOfferDto } from './dto/create-route-offer.dto.js';
import { RouteOffersService } from './route-offers.service.js';
import { Audit } from '../../common/decorators/audit.decorator.js';

@ApiDriverDomain()
@Controller('route-offers')
export class RouteOffersController {
  constructor(private readonly routeOffersService: RouteOffersService) {}

  @ApiOperation({ summary: 'Publish a route offer with free seats' })
  @Audit('ROUTE_OFFER_CREATED', 'route_offers')
  @Post()
  create(@CurrentUserId() userId: number, @Body() dto: CreateRouteOfferDto) {
    return this.routeOffersService.create(userId, dto);
  }

  @ApiOperation({
    summary: 'My open route offer, or null',
    description: 'An offer ends when it is withdrawn, when it expires, and when the ride riders joined through it is over.',
  })
  @Get('my')
  findMine(@CurrentUserId() userId: number) {
    return this.routeOffersService.findMine(userId);
  }

  @ApiOperation({ summary: 'Withdraw my route offer' })
  @Audit('ROUTE_OFFER_WITHDRAWN', 'route_offers')
  @Delete(':id')
  withdraw(
    @CurrentUserId() userId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.routeOffersService.withdraw(userId, id);
  }
}