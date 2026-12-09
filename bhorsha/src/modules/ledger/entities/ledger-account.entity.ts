import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { AccountKind } from '../accounts.js';

/**
 * ledger_accounts (migration 1796630002000): one row per account. The spec (README section 8)
 * calls this table "wallets"; it is named ledger_accounts because a wallet sounds like stored
 * e-money, which ADR-015 rules out. LedgerService reads and writes it with plain SQL.
 */
@Entity('ledger_accounts')
export class LedgerAccount {
  @PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
  id: number;

  @Column({ type: 'enum', enum: AccountKind, enumName: 'ledger_account_kind' })
  kind: AccountKind;

  /** NULL for a platform account. */
  @Column({ name: 'owner_user_id', type: 'integer', nullable: true })
  ownerUserId: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
