import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { assertNotSuspended } from '../../common/suspension.js';
import { inTransaction, type Tx } from '../../common/transaction.js';
import { SEAT_CAPACITY, type VehicleType } from '../fleet/vehicle-type.js';
import { PricingService } from '../pricing/pricing.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { RidesService } from '../trips/rides.service.js';
import { SHARE_PROMPT_SECONDS, SharePromptStatus, type SharePromptRow, toSharePromptView } from './share-prompt.js';

const RUNNING = ['ACCEPTED', 'ARRIVED', 'IN_PROGRESS'];

interface RideFacts {
  id: number;
  driver_id: number | null;
  status: string;
  vehicle_type: VehicleType;
  is_shared: boolean;
}

interface SeatFacts {
  id: number;
  rider_id: number;
  seats: number;
  distance_m: number;
  pickup_lat: string;
  pickup_lng: string;
  locked_fare_paisa: string;
}

/**
 * share_prompts (R9, FR-SH-4): the driver of a solo ride asks the rider to open it for sharing.
 * Accepting lowers the rider's fare to the shared fare at once and opens the free seats to joins;
 * declining, or not answering within 60 s, changes nothing and is not held against the rider.
 */
@Injectable()
export class SharePromptsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly pricing: PricingService,
    private readonly rides: RidesService,
    private readonly realtime: RealtimeService,
  ) {}

  async ask(driver: AuthUser, rideId: number) {
    const row = await inTransaction(this.dataSource, async (tx) => {
      const me = await tx.one<{ suspended_until: Date | null }>(
        'SELECT suspended_until FROM users WHERE id = $1 FOR SHARE',
        [driver.id],
      );
      assertNotSuspended({ suspendedUntil: me?.suspended_until ?? null });
      const ride = await this.lockRide(tx, rideId);
      if (ride.driver_id !== driver.id) {
        throw new ForbiddenException('This ride belongs to another driver');
      }
      if (!RUNNING.includes(ride.status)) {
        throw new ConflictException('This ride is not running');
      }
      if (ride.is_shared) {
        throw new ConflictException('This ride is already shared');
      }
      if (SEAT_CAPACITY[ride.vehicle_type] < 2) {
        throw new ConflictException(`A ${ride.vehicle_type} ride can't be shared: it has room for only one rider`);
      }
      const asked = await tx.one('SELECT id FROM share_prompts WHERE ride_id = $1', [rideId]);
      if (asked) {
        throw new ConflictException('You already asked on this ride: a rider is asked only once');
      }
      const seat = await this.soloSeat(tx, rideId);
      if (seat.seats >= SEAT_CAPACITY[ride.vehicle_type]) {
        throw new ConflictException('No seat would be left for a co-rider');
      }
      const price = await this.pricing.priceTrip(ride.vehicle_type, seat.distance_m, true, {
        pickup: { lat: Number(seat.pickup_lat), lng: Number(seat.pickup_lng) },
      });
      if (price.farePaisa >= Number(seat.locked_fare_paisa)) {
        throw new ConflictException('Sharing would not lower this fare right now, so the rider is not asked');
      }
      return tx.one<SharePromptRow>(
        `INSERT INTO share_prompts (ride_id, passenger_id, rider_id, driver_id, solo_fare_paisa, shared_fare_paisa,
                                    pricing_snapshot, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now() + make_interval(secs => $8))
         RETURNING *`,
        [
          rideId,
          seat.id,
          seat.rider_id,
          driver.id,
          seat.locked_fare_paisa,
          price.farePaisa,
          JSON.stringify(price.snapshot),
          SHARE_PROMPT_SECONDS,
        ],
      );
    });
    void this.realtime.rideChanged(rideId); // the rider's app shows the question
    return toSharePromptView(row as SharePromptRow);
  }

  /** The prompt of a ride, for its driver and its rider. 404 when nobody asked. */
  async forRide(user: AuthUser, rideId: number) {
    const [row]: SharePromptRow[] = await this.dataSource.query('SELECT * FROM share_prompts WHERE ride_id = $1', [rideId]);
    if (!row || (row.rider_id !== user.id && row.driver_id !== user.id)) {
      throw new NotFoundException('Nobody asked to share this ride');
    }
    return toSharePromptView(row);
  }

  async accept(rider: AuthUser, promptId: number) {
    const rideId = await this.rideOfOpenPrompt(rider, promptId);
    const row = await inTransaction(this.dataSource, async (tx) => {
      // Lock order: the ride first, then the prompt (the order every seat transaction uses).
      const ride = await this.lockRide(tx, rideId);
      const prompt = await this.lockOpenPrompt(tx, promptId);
      if (!RUNNING.includes(ride.status) || ride.is_shared) {
        throw new ConflictException('This ride can no longer be opened for sharing');
      }
      await this.rides.openForSharing(tx, rideId, prompt.passenger_id, Number(prompt.shared_fare_paisa), {
        ...prompt.pricing_snapshot,
        sharePromptId: prompt.id,
        soloFarePaisa: Number(prompt.solo_fare_paisa),
      });
      return this.answer(tx, promptId, SharePromptStatus.ACCEPTED);
    });
    void this.realtime.rideChanged(rideId);
    return toSharePromptView(row);
  }

  async decline(rider: AuthUser, promptId: number) {
    const rideId = await this.rideOfOpenPrompt(rider, promptId);
    const row = await inTransaction(this.dataSource, async (tx) => {
      await this.lockOpenPrompt(tx, promptId);
      return this.answer(tx, promptId, SharePromptStatus.DECLINED);
    });
    void this.realtime.rideChanged(rideId);
    return toSharePromptView(row);
  }

  /**
   * Checks the prompt is this rider's and still open. A PENDING prompt past its 60 s is closed as
   * EXPIRED here, in its own statement, so the 409 that follows doesn't roll the closing back.
   */
  private async rideOfOpenPrompt(rider: AuthUser, promptId: number): Promise<number> {
    const [row]: SharePromptRow[] = await this.dataSource.query('SELECT * FROM share_prompts WHERE id = $1', [promptId]);
    if (!row || row.rider_id !== rider.id) {
      throw new NotFoundException('Share request not found');
    }
    await this.dataSource.query(
      `UPDATE share_prompts SET status = 'EXPIRED', responded_at = expires_at
        WHERE id = $1 AND status = 'PENDING' AND expires_at <= now()`,
      [promptId],
    );
    return row.ride_id;
  }

  private async lockOpenPrompt(tx: Tx, promptId: number): Promise<SharePromptRow> {
    const prompt = (await tx.one<SharePromptRow>('SELECT * FROM share_prompts WHERE id = $1 FOR UPDATE', [promptId]))!;
    if (prompt.status === SharePromptStatus.EXPIRED || new Date(prompt.expires_at).getTime() <= Date.now()) {
      throw new ConflictException(`The driver's question ran out after ${SHARE_PROMPT_SECONDS} s: nothing changed`);
    }
    if (prompt.status !== SharePromptStatus.PENDING) {
      throw new ConflictException(`You already answered: ${prompt.status}`);
    }
    return prompt;
  }

  private async answer(tx: Tx, promptId: number, status: SharePromptStatus): Promise<SharePromptRow> {
    return (await tx.one<SharePromptRow>(
      `UPDATE share_prompts SET status = $2, responded_at = now() WHERE id = $1 AND status = 'PENDING' RETURNING *`,
      [promptId, status],
    ))!;
  }

  private async lockRide(tx: Tx, rideId: number): Promise<RideFacts> {
    const ride = await tx.one<RideFacts>(
      'SELECT id, driver_id, status, vehicle_type, is_shared FROM rides WHERE id = $1 FOR UPDATE',
      [rideId],
    );
    if (!ride) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    return ride;
  }

  /** The solo ride's one live seat: the rider's own booking. */
  private async soloSeat(tx: Tx, rideId: number): Promise<SeatFacts> {
    const seats = await tx.rows<SeatFacts>(
      `SELECT id, rider_id, seats, distance_m, pickup_lat, pickup_lng, locked_fare_paisa
         FROM ride_passengers WHERE ride_id = $1 AND status IN ('CONFIRMED', 'PICKED_UP')`,
      [rideId],
    );
    if (seats.length !== 1) {
      throw new ConflictException('This ride has no single rider to ask');
    }
    return seats[0];
  }
}
