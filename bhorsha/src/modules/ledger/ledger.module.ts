import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EarningsController, RiderBalanceController } from './earnings.controller.js';
import { LedgerAccount } from './entities/ledger-account.entity.js';
import { LedgerEntry, LedgerTransfer } from './entities/ledger-entry.entity.js';
import { PaymentIntent, PaymentReconciliation, PaymentRefund } from './entities/payment-intent.entity.js';
import { FakeCheckoutController } from './fake-checkout.controller.js';
import { LedgerReportsService } from './ledger-reports.service.js';
import { LedgerController } from './ledger.controller.js';
import { LedgerService } from './ledger.service.js';
import { PaymentReconciliationService } from './payment-reconciliation.service.js';
import { PaymentSweepService } from './payment-sweep.service.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { BkashPaymentProvider } from './providers/bkash.provider.js';
import { FakePaymentProvider } from './providers/fake.provider.js';
import { PAYMENT_PROVIDER, type PaymentProvider } from './providers/payment-provider.js';

const logger = new Logger('Payments');

/**
 * PAYMENT_PROVIDER=bkash talks to bKash with the BKASH_* settings; fake (the default outside
 * production) needs no account. Any other value stops the API from starting.
 */
export function paymentProviderFrom(config: ConfigService): PaymentProvider {
  const name = config.get<string>('PAYMENT_PROVIDER', 'fake');
  if (name === 'bkash') {
    return new BkashPaymentProvider({
      baseUrl: config.getOrThrow<string>('BKASH_BASE_URL'),
      appKey: config.getOrThrow<string>('BKASH_APP_KEY'),
      appSecret: config.getOrThrow<string>('BKASH_APP_SECRET'),
      username: config.getOrThrow<string>('BKASH_USERNAME'),
      password: config.getOrThrow<string>('BKASH_PASSWORD'),
    });
  }
  if (name !== 'fake') {
    throw new Error(`PAYMENT_PROVIDER must be fake or bkash, not ${name}`);
  }
  if (config.get<string>('NODE_ENV') === 'production') {
    logger.warn('PAYMENT_PROVIDER=fake in production (ALLOW_FAKE_PAYMENTS): fares are marked paid with no money moving');
  }
  const port = config.get<string>('PORT', '3000');
  return new FakePaymentProvider(config.get<string>('PUBLIC_API_URL', `http://localhost:${port}`));
}

/**
 * Owns ledger_accounts, ledger_transfers, ledger_entries, payment_intents, payment_refunds and
 * payment_reconciliations: all money movement (README section 8, boundary rule 3 "Only ledger
 * moves money", and section 14).
 *
 * Ledger is a leaf module. Trips and fleet import it; it imports no other domain module and
 * never reads their tables. They pass it ids, amounts and their own transaction (Tx).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      LedgerAccount,
      LedgerTransfer,
      LedgerEntry,
      PaymentIntent,
      PaymentRefund,
      PaymentReconciliation,
    ]),
  ],
  controllers: [
    EarningsController,
    RiderBalanceController,
    LedgerController,
    FakeCheckoutController, // before PaymentsController: /payments/fake-checkout/:ref, not /payments/:id
    PaymentsController,
  ],
  providers: [
    LedgerService,
    LedgerReportsService,
    PaymentsService,
    PaymentSweepService,
    PaymentReconciliationService,
    { provide: PAYMENT_PROVIDER, inject: [ConfigService], useFactory: paymentProviderFrom },
  ],
  exports: [LedgerService, PaymentsService],
})
export class LedgerModule {}
