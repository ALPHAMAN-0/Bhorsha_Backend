import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Audit } from '../../common/decorators/audit.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Idempotent } from '../../common/decorators/idempotency-key.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ApiPagination } from '../../common/dto/page.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { tkToPaisa } from '../../common/money.js';
import { Role } from '../identity/entities/user.entity.js';
import { CONFIRM_EXAMPLES, REFUND_EXAMPLES } from './api-docs.js';
import { ConfirmPaymentDto } from './dto/confirm-payment.dto.js';
import { ListPaymentsQueryDto } from './dto/list-payments-query.dto.js';
import { RefundPaymentDto } from './dto/refund-payment.dto.js';
import { ResolveRefundDto } from './dto/resolve-refund.dto.js';
import { RunReconciliationDto } from './dto/run-reconciliation.dto.js';
import { dhakaDate, PaymentReconciliationService } from './payment-reconciliation.service.js';
import { PaymentsService } from './payments.service.js';

const DAY_MS = 24 * 60 * 60_000;

/**
 * Payments through bKash (or the fake provider), amounts in Tk. Starting one is
 * POST /rides/:id/payment (a seat's fare, in trips) or POST /drivers/me/dues/settle.
 * Specific routes come before /payments/:id.
 */
@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly reconciliation: PaymentReconciliationService,
  ) {}

  @Get()
  @Roles(Role.ADMIN, Role.SUPPORT)
  @ApiPagination()
  @ApiOperation({ summary: 'All payments, newest first; filter by status and purpose (Admin / Support)' })
  findAll(@Query() query: ListPaymentsQueryDto) {
    return this.payments.findAll(query);
  }

  @Get('my')
  @ApiPagination()
  @ApiOperation({ summary: 'My payments and their refunds, newest first' })
  findMine(@CurrentUser() user: AuthUser, @Query() query: PaginationQueryDto) {
    return this.payments.findMine(user.id, query.page, query.limit);
  }

  @Get('reconciliations')
  @Roles(Role.ADMIN, Role.SUPPORT)
  @ApiOperation({
    summary: 'The nightly payment checks and their mismatches (Admin / Support)',
    description:
      'Each night at 02:00 (Dhaka) the payments of the day before are compared with bKash and with the ' +
      'ledger (FR-PA-5). Every mismatch is an ops ticket: a payment taken but not recorded, a refund ' +
      'missing from the ledger, a payment stuck PENDING...',
  })
  reconciliations() {
    return this.reconciliation.list();
  }

  @Post('reconciliations')
  @Roles(Role.ADMIN)
  @Audit('PAYMENTS_RECONCILED', 'payment_reconciliations')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check the payments of a day now (Admin)', description: 'Runs the nightly check again for one day.' })
  reconcile(@Body() dto: RunReconciliationDto) {
    const today = dhakaDate(Date.now());
    const day = dto.date ?? dhakaDate(Date.now() - DAY_MS);
    if (day > today || day < dhakaDate(Date.now() - 2 * 366 * DAY_MS)) {
      throw new BadRequestException('date must be a day from the last 2 years, not in the future');
    }
    return this.reconciliation.run(day, true);
  }

  @Post('refunds/:refundId/resolve')
  @Roles(Role.ADMIN)
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  @Audit('PAYMENT_REFUND_RESOLVED', 'payment_refunds')
  @ApiOperation({
    summary: 'Record the result of a refund bKash left unclear (Admin)',
    description:
      'For a refund still PENDING (the nightly check lists it as STUCK_REFUND): bKash could not tell it from ' +
      'another refund of the payment, or did not answer for 2 days. Check the bKash merchant portal, then record ' +
      'SUCCEEDED (paid back) or FAILED (never paid: the amount goes back to the payment). 409 if it is not PENDING.',
  })
  resolveRefund(@Param('refundId', ParseIntPipe) refundId: number, @Body() dto: ResolveRefundDto) {
    return this.payments.resolveRefund(refundId, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One payment with its refunds (its payer, or Admin / Support)' })
  findOne(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.payments.findOne(user, id);
  }

  @Post(':id/confirm')
  @Idempotent()
  @Audit('PAYMENT_CONFIRMED', 'payment_intents')
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: ConfirmPaymentDto, examples: CONFIRM_EXAMPLES })
  @ApiOperation({
    summary: 'Back from the checkout: record the payment (its payer)',
    description:
      "The app's return page calls this with what the checkout added to the URL. The API asks bKash for " +
      'the real status: SUCCEEDED (the fare is held until the drop-off, or your dues go down), FAILED, or ' +
      'still PENDING. Calling it again changes nothing.',
  })
  confirm(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ConfirmPaymentDto) {
    return this.payments.confirm(user, id, dto.status);
  }

  @Post(':id/refund')
  @Roles(Role.ADMIN, Role.SUPPORT)
  @Idempotent()
  @Audit('PAYMENT_REFUNDED', 'payment_refunds')
  @ApiBody({ type: RefundPaymentDto, examples: REFUND_EXAMPLES })
  @ApiOperation({
    summary: 'Refund all or part of a payment (Admin / Support)',
    description:
      'Through the ledger (FR-PA-4): before the drop-off the money comes from the held fare; after it, ' +
      'from the commission and the driver, in the fare\'s own proportions. The refund is PENDING until ' +
      'bKash answers; a refused refund gives the amount back to the payment.',
  })
  refund(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: RefundPaymentDto) {
    return this.payments.refund({
      intentId: id,
      amountPaisa: tkToPaisa(dto.amountTk),
      reason: dto.reason,
      caseId: dto.caseId ?? null,
      requestedBy: user.id,
    });
  }
}
