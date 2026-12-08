import { Injectable } from '@nestjs/common';
import { DriversService } from '../fleet/drivers.service.js';
import {
  CancellationPolicy,
  decideCancellationFee,
  type FeeDecision,
} from './cancellation-policy.js';
import { type PassengerRow, type RideRow, point } from './trip-views.js';

/**
 * Works out what cancelling a seat costs (README §11): free for 2 minutes after the driver
 * accepted, free when no driver has accepted or the driver's ETA grew by 5 minutes or more,
 * a fee for the driver after that. Read-only: rides.service posts the fee, in the cancel's transaction.
 */
@Injectable()
export class CancellationFeeService {
  constructor(
    private readonly policy: CancellationPolicy,
    private readonly drivers: DriversService,
  ) {}

  async assess(ride: RideRow, seat: PassengerRow, now: Date = new Date()): Promise<FeeDecision> {
    return decideCancellationFee(
      {
        feePaisa: this.policy.feePaisa(ride.vehicle_type),
        acceptedAt: ride.driver_id === null ? null : ride.accepted_at,
        seatCreatedAt: seat.created_at,
        now,
        acceptedEtaSeconds: seat.accepted_eta_seconds ?? null,
        currentEtaSeconds: await this.currentEta(ride, seat),
      },
      this.policy,
    );
  }

  /** The driver's pickup ETA from their latest location, or null when it is not needed or unknown. */
  private async currentEta(ride: RideRow, seat: PassengerRow): Promise<number | null> {
    if (ride.driver_id === null || seat.accepted_eta_seconds == null) {
      return null;
    }
    const profile = await this.drivers.findMe(ride.driver_id);
    if (profile.lastLat === null || profile.lastLng === null) {
      return null;
    }
    return this.policy.pickupEtaSeconds(
      { lat: profile.lastLat, lng: profile.lastLng },
      point(seat.pickup_lat, seat.pickup_lng),
    );
  }
}
