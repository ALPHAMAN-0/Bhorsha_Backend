import type { Api } from './api';
import { riderName } from './rides';
import type { DropOff, Passenger, Ride } from './types';

/** A rider who was dropped off: what to collect, and what is still to do (change, rating). */
export interface FinishedSeat {
  rideId: number;
  passengerId: number;
  riderId: number;
  rider: string;
  droppedAt: string;
  fareTk: number;
  cashTk: number;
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

/** The same from the ride itself, or null while the rider is still on board. */
export function seatFromRide(ride: Ride, seatId: number): FinishedSeat | null {
  const seat = ride.passengers.find((p) => p.id === seatId);
  if (!seat?.payment || !seat.dropped_at) {
    return null;
  }
  return {
    rideId: ride.id,
    passengerId: seat.id,
    riderId: seat.rider_id,
    rider: riderName(seat),
    droppedAt: seat.dropped_at,
    fareTk: seat.fare_bdt ?? 0,
    cashTk: seat.payment.cash_bdt,
    bkashTk: seat.payment.bkash_bdt,
    creditTk: seat.payment.credit_used_bdt,
    feesTk: seat.payment.fees_bdt,
    jamTk: 0, // only the drop-off's answer has it; the earnings page shows it later
  };
}

/** The riders whose ride ended at a breakdown, because no other driver came. */
export function seatsEndedSince(ride: Ride, breakdown: string): FinishedSeat[] {
  return ride.passengers
    .map((passenger) => seatFromRide(ride, passenger.id))
    .filter((seat) => seat !== null)
    .filter((seat) => Date.parse(seat.droppedAt) >= Date.parse(breakdown));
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
    const ride = rides?.items.find((r) => r.id === rideId);
    const seat = ride && seatFromRide(ride, passenger.id);
    if (seat) {
      return seat;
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
