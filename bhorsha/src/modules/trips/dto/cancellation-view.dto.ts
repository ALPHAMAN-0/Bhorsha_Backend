import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { paisaToTk } from '../../../common/money.js';
import { type FeeDecision, FeeWaiver } from '../cancellation-policy.js';

/** Why a cancel costs a fee or not. FEE_CHARGED reasons and waivers share one list for the apps. */
export enum CancellationReason {
  FREE_WINDOW_ENDED = 'FREE_WINDOW_ENDED',
  NO_DRIVER_YET = 'NO_DRIVER_YET',
  WITHIN_FREE_WINDOW = 'WITHIN_FREE_WINDOW',
  DRIVER_ETA_GREW = 'DRIVER_ETA_GREW',
  FEE_NOT_CONFIGURED = 'FEE_NOT_CONFIGURED',
  DRIVER_CANCELLED = 'DRIVER_CANCELLED',
}

const EXPLANATIONS: Record<CancellationReason, string> = {
  FREE_WINDOW_ENDED: 'The 2 free minutes after the driver accepted are over, so a cancellation fee goes to the driver.',
  NO_DRIVER_YET: 'No driver has accepted yet, so cancelling is free.',
  WITHIN_FREE_WINDOW: 'You are within the 2 free minutes after the driver accepted, so cancelling is free.',
  DRIVER_ETA_GREW: "The driver's arrival time grew by 5 minutes or more, so cancelling is free.",
  FEE_NOT_CONFIGURED: 'No cancellation fee is set for this vehicle, so cancelling is free.',
  DRIVER_CANCELLED: 'The driver cancelled: you pay no fee.',
};

/** What cancelling costs the rider: the answer of GET /rides/:id/cancel-fee, and part of the cancel. */
export class CancellationView {
  @ApiProperty({ description: 'True when a fee is (or was) charged for this seat' })
  fee_charged!: boolean;

  @ApiProperty({ description: 'The fee in Tk; 0 when waived', example: 30 })
  fee_bdt!: number;

  @ApiProperty({ enum: CancellationReason, description: 'Why the fee is charged or waived' })
  reason!: CancellationReason;

  @ApiProperty({ description: 'The reason in words, to show the rider' })
  message!: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'When the free window ends (2 minutes after the driver accepted); null while no driver has accepted',
  })
  free_until!: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "How many seconds later the driver would arrive now than when they accepted; null when unknown",
  })
  eta_growth_seconds!: number | null;

  @ApiPropertyOptional({
    description: 'Cancel only: how the fee was taken. HELD: from your bKash payment (the rest is refunded); DUES: collected with your next cash fare',
    enum: ['HELD', 'DUES', 'BOTH'],
  })
  taken_from?: 'HELD' | 'DUES' | 'BOTH';
}

export function toCancellationView(
  decision: FeeDecision,
  fromHeldPaisa = 0,
): CancellationView {
  const charged = decision.feePaisa > 0;
  const reason = charged
    ? CancellationReason.FREE_WINDOW_ENDED
    : CancellationReason[decision.waivedReason ?? FeeWaiver.NO_DRIVER_YET];
  const view: CancellationView = {
    fee_charged: charged,
    fee_bdt: paisaToTk(decision.feePaisa),
    reason,
    message: EXPLANATIONS[reason],
    free_until: decision.freeUntil,
    eta_growth_seconds: decision.etaGrowthSeconds,
  };
  if (charged) {
    view.taken_from =
      fromHeldPaisa === 0 ? 'DUES' : fromHeldPaisa >= decision.feePaisa ? 'HELD' : 'BOTH';
  }
  return view;
}

/** The driver cancelled after accepting: the rider pays nothing, and it counts as a metric. */
export function driverCancelledView(): CancellationView {
  return {
    fee_charged: false,
    fee_bdt: 0,
    reason: CancellationReason.DRIVER_CANCELLED,
    message: EXPLANATIONS.DRIVER_CANCELLED,
    free_until: null,
    eta_growth_seconds: null,
  };
}
