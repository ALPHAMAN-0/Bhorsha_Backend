import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

export enum PaymentPurpose {
  RIDE_FARE = 'RIDE_FARE',
  DRIVER_DUES = 'DRIVER_DUES',
}

export enum PaymentStatus {
  PENDING = 'PENDING',
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
  EXPIRED = 'EXPIRED',
  REFUNDED = 'REFUNDED',
}

export enum RefundStatus {
  PENDING = 'PENDING',
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
}

/**
 * payment_intents (migration 1796630003000): one attempt to collect money through a provider,
 * for a seat's fare or a driver's dues. Cash fares have no intent. PaymentsService reads and
 * writes it with plain SQL; a trigger enforces the status flow.
 */
@Entity('payment_intents')
export class PaymentIntent {
  @PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
  id: number;

  @Column({ type: 'enum', enum: PaymentPurpose, enumName: 'payment_purpose' })
  purpose: PaymentPurpose;

  @Column({ name: 'payer_user_id', type: 'integer' })
  payerUserId: number;

  @Column({ name: 'ride_passenger_id', type: 'integer', nullable: true })
  ridePassengerId: number | null;

  @Column({ name: 'amount_paisa', type: 'bigint' })
  amountPaisa: number;

  @Column({ name: 'refunded_paisa', type: 'bigint', default: 0 })
  refundedPaisa: number;

  @Column({ type: 'enum', enum: ['FAKE', 'BKASH'], enumName: 'payment_provider' })
  provider: 'FAKE' | 'BKASH';

  @Column({ name: 'provider_ref', type: 'varchar', length: 100, nullable: true })
  providerRef: string | null;

  @Column({ name: 'provider_trx_id', type: 'varchar', length: 100, nullable: true })
  providerTrxId: string | null;

  @Column({ name: 'checkout_url', type: 'varchar', length: 1000, nullable: true })
  checkoutUrl: string | null;

  @Column({ type: 'enum', enum: PaymentStatus, enumName: 'payment_status', default: PaymentStatus.PENDING })
  status: PaymentStatus;

  @Column({ name: 'failure_reason', type: 'varchar', length: 300, nullable: true })
  failureReason: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;
}

/** payment_refunds: each refund of a payment, PENDING until the provider answers. */
@Entity('payment_refunds')
export class PaymentRefund {
  @PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
  id: number;

  @Column({ name: 'payment_intent_id', type: 'integer' })
  paymentIntentId: number;

  @Column({ name: 'amount_paisa', type: 'bigint' })
  amountPaisa: number;

  @Column({ type: 'varchar', length: 300 })
  reason: string;

  @Column({ name: 'case_id', type: 'integer', nullable: true })
  caseId: number | null;

  @Column({ name: 'after_settlement', type: 'boolean' })
  afterSettlement: boolean;

  @Column({ type: 'enum', enum: RefundStatus, enumName: 'refund_status', default: RefundStatus.PENDING })
  status: RefundStatus;

  @Column({ name: 'provider_refund_ref', type: 'varchar', length: 100, nullable: true })
  providerRefundRef: string | null;

  @Column({ name: 'failure_reason', type: 'varchar', length: 300, nullable: true })
  failureReason: string | null;

  @Column({ name: 'requested_by', type: 'integer', nullable: true })
  requestedBy: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;
}

/** payment_reconciliations: one nightly check of a day's payments (FR-PA-5). */
@Entity('payment_reconciliations')
export class PaymentReconciliation {
  @PrimaryGeneratedColumn('identity', { generatedIdentity: 'ALWAYS' })
  id: number;

  @Column({ name: 'run_date', type: 'date' })
  runDate: string;

  @Column({ type: 'varchar', length: 10 })
  status: 'RUNNING' | 'DONE' | 'FAILED';

  @Column({ name: 'payments_checked', type: 'integer' })
  paymentsChecked: number;

  @Column({ name: 'mismatch_count', type: 'integer' })
  mismatchCount: number;

  @Column({ type: 'jsonb' })
  mismatches: unknown[];

  @Column({ type: 'varchar', length: 500, nullable: true })
  error: string | null;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;
}
