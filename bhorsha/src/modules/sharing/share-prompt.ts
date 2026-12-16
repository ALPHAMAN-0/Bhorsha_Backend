import { paisaToTk } from '../../common/money.js';

/** README §12: a driver's question to a rider needs the rider's answer within 60 s. */
export const SHARE_PROMPT_SECONDS = 60;

export enum SharePromptStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  DECLINED = 'DECLINED',
  /** No answer within 60 s: the same as a decline, and just as free. */
  EXPIRED = 'EXPIRED',
}

export interface SharePromptRow {
  id: number;
  ride_id: number;
  passenger_id: number;
  rider_id: number;
  driver_id: number;
  status: SharePromptStatus;
  solo_fare_paisa: string;
  shared_fare_paisa: string;
  pricing_snapshot: Record<string, unknown>;
  expires_at: Date;
  responded_at: Date | null;
  created_at: Date;
}

/** A PENDING prompt whose 60 s ran out is shown as EXPIRED even before the row says so. */
export function effectiveStatus(row: Pick<SharePromptRow, 'status' | 'expires_at'>, now = new Date()): SharePromptStatus {
  return row.status === SharePromptStatus.PENDING && new Date(row.expires_at).getTime() <= now.getTime()
    ? SharePromptStatus.EXPIRED
    : row.status;
}

export function toSharePromptView(row: SharePromptRow, now = new Date()) {
  const status = effectiveStatus(row, now);
  const solo = Number(row.solo_fare_paisa);
  const shared = Number(row.shared_fare_paisa);
  return {
    id: row.id,
    ride_id: row.ride_id,
    status,
    solo_fare_tk: paisaToTk(solo),
    shared_fare_tk: paisaToTk(shared),
    saving_tk: paisaToTk(solo - shared),
    expires_at: row.expires_at,
    seconds_left:
      status === SharePromptStatus.PENDING
        ? Math.max(0, Math.ceil((new Date(row.expires_at).getTime() - now.getTime()) / 1000))
        : 0,
    responded_at: row.responded_at,
  };
}
