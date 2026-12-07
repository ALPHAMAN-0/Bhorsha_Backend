import { Controller, Get, Inject, NotFoundException, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator.js';
import { type FakeOutcome, FakePaymentProvider } from './providers/fake.provider.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './providers/payment-provider.js';

const OUTCOMES: FakeOutcome[] = ['success', 'failure', 'cancel'];

/**
 * The fake provider's checkout page (PAYMENT_PROVIDER=fake only): it stands in for bKash's page.
 * Opening the checkout URL "pays"; ?outcome=failure or ?outcome=cancel tries the other paths.
 * Then it sends the payer back to the app's return page, like bKash does.
 */
@ApiTags('Payments')
@Controller('payments/fake-checkout')
export class FakeCheckoutController {
  constructor(@Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider) {}

  @Public()
  @Get(':ref')
  @ApiQuery({ name: 'outcome', required: false, enum: OUTCOMES, description: 'What the payer does (default success)' })
  @ApiOperation({
    summary: 'Test checkout page of the fake provider (no login)',
    description: 'Answers 302 to the return URL with paymentID and status, as bKash does. 404 with real bKash.',
  })
  pay(@Param('ref') ref: string, @Query('outcome') outcome: string | undefined, @Res() res: Response) {
    const choice = (OUTCOMES as string[]).includes(outcome ?? '') ? (outcome as FakeOutcome) : 'success';
    const returnTo = this.provider instanceof FakePaymentProvider ? this.provider.choose(ref, choice) : null;
    if (!returnTo) {
      throw new NotFoundException('No such test checkout');
    }
    res.redirect(302, returnTo);
  }
}
