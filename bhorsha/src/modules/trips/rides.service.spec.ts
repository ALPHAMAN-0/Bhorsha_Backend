import { ConflictException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { LedgerService } from '../ledger/ledger.service.js';
import type { PaymentsService } from '../ledger/payments.service.js';
import type { CancellationFeeService } from './cancellation-fee.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import type { PricingService } from '../pricing/pricing.service.js';
import { RidesService } from './rides.service.js';
import type { SeatRefundService } from './seat-refund.service.js';

const driver: AuthUser = { id: 20, role: Role.DRIVER, suspendedUntil: null };

interface Seat {
  id: number;
  rider_id: number;
  status: string;
}

/** A fake database for cancelRide(): shared ride 8, driven by user 20, with these seats. */
function setup(rideStatus: string, seats: Seat[]) {
  const ride = {
    id: 8,
    status: rideStatus,
    driver_id: 20,
    vehicle_type: 'CAR',
    is_shared: true,
    seats_total: 3,
    seats_free: 1,
  };
  const records = (rows: object[]) => ({ records: rows });
  const query = vi.fn((sql: string) => {
    if (sql.includes('UPDATE ride_passengers')) {
      return records(seats.filter((s) => s.status === 'CONFIRMED').map((s) => ({ id: s.id })));
    }
    if (sql.includes("UPDATE rides SET status = 'COMPLETED'")) {
      ride.status = 'COMPLETED';
      return records([]);
    }
    if (sql.includes("UPDATE rides SET status = 'CANCELLED'")) {
      ride.status = 'CANCELLED';
      return records([{ id: ride.id }]);
    }
    if (sql.includes('FROM rides WHERE id = $1')) {
      return records([{ ...ride }]);
    }
    if (sql.includes('FROM ride_passengers WHERE ride_id = $1')) {
      return records(seats.map((s) => ({ ...s, ride_id: ride.id, seats: 1 })));
    }
    return records([]); // the seats shown with the ride
  });
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query,
  };
  const refundSoon = vi.fn();
  const rideChanged = vi.fn();
  const service = new RidesService(
    {} as PricingService,
    { createQueryRunner: () => runner } as unknown as DataSource,
    {} as PaymentsService,
    { refundSoon } as unknown as SeatRefundService,
    {} as LedgerService,
    {} as CancellationFeeService,
    { rideChanged } as unknown as RealtimeService,
    { assertOffered: vi.fn(), availability: vi.fn() } as never,
    { enabled: false, closeRun: vi.fn().mockResolvedValue([]), notifyWithdrawn: vi.fn() } as never, // dispatch off: the pull model
    { enabled: false } as never, // women-only sharing (R16): off
  );
  const ran = (part: string) => query.mock.calls.some(([sql]) => sql.includes(part));
  return { service, ran, refundSoon, rideChanged };
}

describe('RidesService.cancelRide by the driver', () => {
  it('completes a shared ride that already dropped someone off, and closes the waiting seat', async () => {
    const { service, ran, refundSoon } = setup('IN_PROGRESS', [
      { id: 31, rider_id: 12, status: 'DROPPED' },
      { id: 32, rider_id: 13, status: 'CONFIRMED' },
    ]);

    const view = await service.cancelRide(driver, 8);

    expect(view.status).toBe('COMPLETED');
    expect(ran('DRIVER_CANCELLED')).toBe(false);
    expect(refundSoon).toHaveBeenCalledWith([32], 'CANCELLED');
  });

  it('cancels a ride nobody has ridden yet', async () => {
    const { service, ran, refundSoon } = setup('ACCEPTED', [
      { id: 32, rider_id: 13, status: 'CONFIRMED' },
    ]);

    const view = await service.cancelRide(driver, 8);

    expect(view.status).toBe('CANCELLED');
    expect(ran("status = 'COMPLETED'")).toBe(false);
    expect(refundSoon).toHaveBeenCalledWith([32], 'CANCELLED');
  });

  it('tells the ride room after the commit, and not when the cancel is refused', async () => {
    const { service, rideChanged } = setup('ACCEPTED', [{ id: 32, rider_id: 13, status: 'CONFIRMED' }]);
    await service.cancelRide(driver, 8);
    expect(rideChanged).toHaveBeenCalledExactlyOnceWith(8);

    const refused = setup('IN_PROGRESS', [{ id: 32, rider_id: 13, status: 'PICKED_UP' }]);
    await expect(refused.service.cancelRide(driver, 8)).rejects.toBeInstanceOf(ConflictException);
    expect(refused.rideChanged).not.toHaveBeenCalled();
  });

  it('refuses while a passenger is on board', async () => {
    const { service } = setup('IN_PROGRESS', [
      { id: 31, rider_id: 12, status: 'DROPPED' },
      { id: 32, rider_id: 13, status: 'PICKED_UP' },
    ]);

    await expect(service.cancelRide(driver, 8)).rejects.toBeInstanceOf(ConflictException);
  });
});
