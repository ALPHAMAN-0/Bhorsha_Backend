import { BadRequestException, Body, ConflictException, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { Idempotent } from '../../common/decorators/idempotency-key.decorator.js';
import { paisaToTk, tkToPaisa } from '../../common/money.js';
import { CurrentUserId } from '../../common/decorators/current-user-id.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { Role } from '../identity/entities/user.entity.js';
import { EarningsQueryDto } from './dto/earnings-query.dto.js';
import { LedgerQueryDto } from './dto/ledger-query.dto.js';
import { SettleDuesDto } from './dto/settle-dues.dto.js';
import { PaymentPurpose } from './entities/payment-intent.entity.js';
import { LedgerService } from './ledger.service.js';
import { PaymentsService } from './payments.service.js';
import {
  DRIVER_ACCOUNTS,
  pageOfEntries,
  RIDER_ACCOUNTS,
  toDriverPositionView,
  toRiderPositionView,
} from './payment-views.js';
import { toRideEarningsView } from './ride-earnings.js';

/** What the logged-in driver earned and owes (README §14). Amounts in Tk. */
@ApiTags('Driver earnings')
@Roles(Role.DRIVER)
@Controller('drivers/me')
export class EarningsController {
  constructor(
    private readonly ledger: LedgerService,
    private readonly payments: PaymentsService,
  ) {}

  @Post('dues/settle')
  @Idempotent()
  @Audit('DUES_PAYMENT_STARTED', 'payment_intents')
  @ApiOperation({
    summary: 'Pay my dues through bKash (Driver)',
    description:
      'Starts a bKash payment of what you owe (or amountTk of it) and returns its checkoutUrl. After you pay, ' +
      'your app calls POST /payments/:id/confirm; your dues go down and, below the limit, you can go online.',
  })
  async settleDues(@CurrentUserId() userId: number, @Body() dto: SettleDuesDto) {
    const position = await this.ledger.driverPosition(userId);
    const owed = Math.max(0 - position.netPaisa, 0);
    if (owed === 0) {
      throw new ConflictException('You owe nothing');
    }
    const amountPaisa = dto.amountTk === undefined ? owed : tkToPaisa(dto.amountTk);
    if (amountPaisa > owed) {
      throw new BadRequestException(`You owe Tk ${paisaToTk(owed)}: pay at most that`);
    }
    return this.payments.start({
      purpose: PaymentPurpose.DRIVER_DUES,
      payerUserId: userId,
      amountPaisa,
      returnTo: dto.returnTo,
    });
  }

  @Get('earnings')
  @ApiOperation({
    summary: 'My earnings and dues, with their entries (Driver)',
    description:
      'duesTk: commission on cash fares you owe the platform. earningsTk: what the platform owes you ' +
      '(fares paid by bKash, cancellation fees, jam protection). netTk = earningsTk - duesTk. When you owe ' +
      'more than duesLimitTk you cannot go online until you settle. rideEarnings (for the from/to period, ' +
      'default everything): cancellationFeesEarnedTk, the fees riders paid you for late cancels; ' +
      'cashFaresCollectedTk, the cash part of fares you took, cashCommissionTk the commission on it and ' +
      'netCashEarningsTk what you keep, jamProtectionTk the jam protection the platform paid you in the period (also in earningsTk). Counted from your rides, not the ledger: cash you hold is not ' +
      'posted. Entries are newest first; send the last id as cursor for the next page.',
  })
  async earnings(
    @CurrentUserId() userId: number,
    @Query() query: EarningsQueryDto,
  ) {
    if (query.from && query.to && new Date(query.from) >= new Date(query.to)) {
      throw new BadRequestException('from must be before to');
    }
    const position = await this.ledger.driverPosition(userId);
    const rideEarnings = await this.ledger.rideEarnings(
      userId,
      query.from ? new Date(query.from) : null,
      query.to ? new Date(query.to) : null,
    );
    const rows = await this.ledger.entriesOf(
      userId,
      DRIVER_ACCOUNTS,
      query.cursor ?? null,
      query.limit + 1, // one more than asked: is there a next page?
    );
    const { entries, nextCursor } = pageOfEntries(rows, query.limit);
    return {
      data: {
        ...toDriverPositionView(position),
        rideEarnings: toRideEarningsView(rideEarnings, { from: query.from ?? null, to: query.to ?? null }),
        entries,
      },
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
