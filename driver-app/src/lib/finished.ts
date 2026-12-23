import type { Api } from './api';
import { riderName } from './rides';
import type { DropOff, Passenger } from './types';

/** A rider who was dropped off: what to collect, and what is still to do (change, rating). */
export interface FinishedSeat {
  rideId: number;
  passengerId: number;
  riderId: number;
  rider: string;
  droppedAt: string;
  fareTk: number;
  /** null: the answer to the drop-off was lost, and the API gives the amount only there. */
  cashTk: number | null;
  bkashTk: number;
  creditTk: number;
  feesTk: number;
  jamTk: number;
  changeTk?: number;
  stars?: number;
}

const KEEP_HOURS = 12;
const KEEP_MOST = 6;

export function finishedSeat(
  passenger: Passenger,
  answer: DropOff,
): FinishedSeat {
  const { payment } = answer;
  return {
    rideId: answer.rideId,
    passengerId: answer.passengerId,
    riderId: passenger.rider_id,
    rider: riderName(passenger),
    droppedAt: answer.droppedAt,
    fareTk: answer.fareTk,
    cashTk: payment.cashToCollectTk,
    bkashTk: payment.paidByBkashTk,
    creditTk: payment.creditUsedTk,
    feesTk: payment.feesCollectedTk,
    jamTk: answer.jamProtectionTk,
  };
}

/** The drop-off went through but its answer never arrived: the amount to collect is unknown. */
export function finishedWithoutAnswer(
  rideId: number,
  passenger: Passenger,
  now: number,
): FinishedSeat {
  return {
    rideId,
    passengerId: passenger.id,
    riderId: passenger.rider_id,
    rider: riderName(passenger),
    droppedAt: new Date(now).toISOString(),
    fareTk: passenger.fare_bdt ?? 0,
    cashTk: null,
    bkashTk: 0,
    creditTk: 0,
    feesTk: 0,
    jamTk: 0,
  };
}

/**
 * Drops a rider off. When the answer gets lost on the way, trying again is refused (they are no
 * longer on board), so the ride itself is asked whether the drop-off went through.
 */
export async function dropOff(
  api: Pick<Api, 'dropoff' | 'myRides'>,
  rideId: number,
  passenger: Passenger,
): Promise<FinishedSeat> {
  try {
    return finishedSeat(passenger, await api.dropoff(rideId, passenger.id));
  } catch (error) {
    const rides = await api.myRides().catch(() => null);
    const seat = rides?.items
      .find((ride) => ride.id === rideId)
      ?.passengers.find((p) => p.id === passenger.id);
    if (seat?.status === 'DROPPED') {
      return finishedWithoutAnswer(rideId, seat, Date.now());
    }
    throw error;
  }
}

/** Newest first, one entry per seat, without old ones. */
export function withSeat(
  seats: FinishedSeat[],
  seat: FinishedSeat,
  now: number,
): FinishedSeat[] {
  const oldest = now - KEEP_HOURS * 3_600_000;
  return [seat, ...seats.filter((s) => s.passengerId !== seat.passengerId)]
    .filter((s) => Date.parse(s.droppedAt) > oldest)
    .slice(0, KEEP_MOST);
}
