import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { TransferKind } from '../accounts.js';

/**
 * ledger_transfers: one money event. business_key ("fare:42") makes posting an event twice
 * record it once. Its entries sum to zero (checked by the database at commit).
 */
@Entity('ledger_transfers')
export class LedgerTransfer {
  @PrimaryGeneratedColumn('identity', {
    type: 'bigint',
    generatedIdentity: 'ALWAYS',
  })
  id: number;

  @Column({
    type: 'enum',
    enum: TransferKind,
    enumName: 'ledger_transfer_kind',
  })
  kind: TransferKind;

  @Column({ name: 'business_key', type: 'varchar', length: 120 })
  businessKey: string;

  @Column({ name: 'ride_passenger_id', type: 'integer', nullable: true })
  ridePassengerId: number | null;

  @Column({ name: 'payment_intent_id', type: 'integer', nullable: true })
  paymentIntentId: number | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  memo: string | null;

  @Column({ name: 'created_by', type: 'integer', nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

/**
 * ledger_entries: the append-only lines of a transfer. amount_paisa is signed: debit +, credit -.
 * A trigger refuses UPDATE and DELETE; a deferred constraint trigger checks each transfer sums to 0.
 */
@Entity('ledger_entries')
export class LedgerEntry {
  @PrimaryGeneratedColumn('identity', {
    type: 'bigint',
    generatedIdentity: 'ALWAYS',
  })
  id: number;

  @Column({ name: 'transfer_id', type: 'bigint' })
  transferId: number;

  @Column({ name: 'account_id', type: 'integer' })
  accountId: number;

  @Column({ name: 'amount_paisa', type: 'bigint' })
  amountPaisa: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
