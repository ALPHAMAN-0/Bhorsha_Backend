import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  EarningsController,
  RiderBalanceController,
} from './earnings.controller.js';
import { LedgerAccount } from './entities/ledger-account.entity.js';
import { LedgerEntry, LedgerTransfer } from './entities/ledger-entry.entity.js';
import { LedgerReportsService } from './ledger-reports.service.js';
import { LedgerController } from './ledger.controller.js';
import { LedgerService } from './ledger.service.js';
import { PaymentSweepService } from './payment-sweep.service.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

/**
 * Owns ledger_accounts, ledger_transfers, ledger_entries and payment_intents: all money
 * movement (README section 8, boundary rule 3 "Only ledger moves money", and section 14).
 *
 * Ledger is a leaf module. Trips, fleet and trust import it; it imports no other domain module
 * and never reads their tables. They pass it ids, amounts and their own transaction (Tx from
 * common/transaction.ts).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([LedgerAccount, LedgerTransfer, LedgerEntry]),
  ],
  controllers: [
    EarningsController,
    RiderBalanceController,
    LedgerController,
    PaymentsController,
  ],
  providers: [
    LedgerService,
    LedgerReportsService,
    PaymentsService,
    PaymentSweepService,
  ],
  exports: [LedgerService, PaymentsService],
})
export class LedgerModule {}
