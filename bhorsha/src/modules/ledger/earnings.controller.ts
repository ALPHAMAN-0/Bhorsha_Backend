import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUserId } from '../../common/decorators/current-user-id.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { Role } from '../identity/entities/user.entity.js';
import { LedgerQueryDto } from './dto/ledger-query.dto.js';
import { LedgerService } from './ledger.service.js';
import {
  DRIVER_ACCOUNTS,
  pageOfEntries,
  RIDER_ACCOUNTS,
  toDriverPositionView,
  toRiderPositionView,
} from './payment-views.js';

/** What the logged-in driver earned and owes (README §14). Amounts in Tk. */
@ApiTags('Driver earnings')
@Roles(Role.DRIVER)
@Controller('drivers/me')
export class EarningsController {
  constructor(private readonly ledger: LedgerService) {}

  @Get('earnings')
  @ApiOperation({
    summary: 'My earnings and dues, with their entries (Driver)',
    description:
      'duesTk: commission on cash fares you owe the platform. earningsTk: what the platform owes you ' +
      '(fares paid by bKash, cancellation fees, jam protection). netTk = earningsTk - duesTk. When you owe ' +
      'more than duesLimitTk you cannot go online until you settle. Entries are newest first; send the ' +
      'last id as cursor for the next page.',
  })
  async earnings(
    @CurrentUserId() userId: number,
    @Query() query: LedgerQueryDto,
  ) {
    const position = await this.ledger.driverPosition(userId);
    const rows = await this.ledger.entriesOf(
      userId,
      DRIVER_ACCOUNTS,
      query.cursor ?? null,
      query.limit + 1, // one more than asked: is there a next page?
    );
    const { entries, nextCursor } = pageOfEntries(rows, query.limit);
    return {
      data: { ...toDriverPositionView(position), entries },
      meta: { limit: query.limit, nextCursor },
    };
  }
}

/** The logged-in rider's ride credit and unpaid fees. Amounts in Tk. */
@ApiTags('Rider Domain')
@Roles(Role.RIDER)
@Controller('riders/me')
export class RiderBalanceController {
  constructor(private readonly ledger: LedgerService) {}

  @Get('balance')
  @ApiOperation({
    summary: 'My ride credit and unpaid fees (Rider)',
    description:
      'creditTk: change a driver could not give you, kept as ride credit; it pays part of your next cash ' +
      'fare and can never be withdrawn. feesOwedTk: cancellation fees not paid yet; the next driver ' +
      'collects them with your cash fare.',
  })
  async balance(
    @CurrentUserId() userId: number,
    @Query() query: LedgerQueryDto,
  ) {
    const position = await this.ledger.riderPosition(userId);
    const rows = await this.ledger.entriesOf(
      userId,
      RIDER_ACCOUNTS,
      query.cursor ?? null,
      query.limit + 1, // one more than asked: is there a next page?
    );
    const { entries, nextCursor } = pageOfEntries(rows, query.limit);
    return {
      data: { ...toRiderPositionView(position), entries },
      meta: { limit: query.limit, nextCursor },
    };
  }
}
