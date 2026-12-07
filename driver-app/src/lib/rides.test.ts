import { describe, expect, it } from 'vitest';
import {
  activeRideOf,
  canCancel,
  formatTk,
  formatWait,
  hasWaitingPassenger,
  isWaitingAtPickup,
  mapLink,
  noShowSecondsLeft,
  riderLabel,
} from './rides';
import type { Passenger, Ride } from './types';

const passenger = (over: Partial<Passenger> = {}): Passenger => ({
  id: 1,
  rider_id: 3,
  status: 'CONFIRMED',
  seats: 1,
  ...over,
});

const ride = (over: Partial<Ride> = {}): Ride => ({
  id: 10,
  status: 'ACCEPTED',
  vehicle_type: 'CAR',
  is_shared: false,
  seats_free: 3,
  driver_id: 5,
  cancel_reason: null,
  passengers: [passenger()],
  ...over,
});

describe('activeRideOf', () => {
  it('finds the running ride this driver drives', () => {
    const rides = [
      ride({ id: 3, status: 'COMPLETED' }),
      ride({ id: 2, status: 'IN_PROGRESS' }),
    ];
    expect(activeRideOf(rides, 5)?.id).toBe(2);
  });

  it('ignores rides the driver only rode in, and finished rides', () => {
    const rides = [
      ride({ id: 4, driver_id: 9 }),
      ride({ id: 3, status: 'CANCELLED' }),
    ];
    expect(activeRideOf(rides, 5)).toBeUndefined();
  });
});

describe('seat checks', () => {
  it('a confirmed seat with no arrival is the next pickup', () => {
    expect(hasWaitingPassenger(ride())).toBe(true);
    expect(
      hasWaitingPassenger(
        ride({
          passengers: [passenger({ arrived_at: '2026-12-06T10:00:00Z' })],
        }),
      ),
    ).toBe(false);
  });

  it('the PIN is asked only after the driver arrived', () => {
    expect(isWaitingAtPickup(passenger())).toBe(false);
    expect(
      isWaitingAtPickup(passenger({ arrived_at: '2026-12-06T10:00:00Z' })),
    ).toBe(true);
    expect(
      isWaitingAtPickup(
        passenger({ status: 'PICKED_UP', arrived_at: '2026-12-06T10:00:00Z' }),
      ),
    ).toBe(false);
  });

  it('the ride can be cancelled only while nobody is on board', () => {
    expect(canCancel(ride())).toBe(true);
    expect(
      canCancel(
        ride({
          status: 'IN_PROGRESS',
          passengers: [passenger({ status: 'PICKED_UP' })],
        }),
      ),
    ).toBe(false);
    expect(canCancel(ride({ status: 'COMPLETED' }))).toBe(false);
  });
});

describe('no-show countdown', () => {
  const arrivedAt = '2026-12-06T10:00:00Z';
  const at = (time: string) => new Date(time).getTime();

  it('counts down 5 minutes from the arrival', () => {
    expect(noShowSecondsLeft(arrivedAt, at('2026-12-06T10:00:00Z'))).toBe(300);
    expect(noShowSecondsLeft(arrivedAt, at('2026-12-06T10:03:55.500Z'))).toBe(
      65,
    );
  });

  it('is 0 once the 5 minutes are over', () => {
    expect(noShowSecondsLeft(arrivedAt, at('2026-12-06T10:05:00Z'))).toBe(0);
    expect(noShowSecondsLeft(arrivedAt, at('2026-12-06T10:09:00Z'))).toBe(0);
  });

  it('shows the wait as m:ss', () => {
    expect(formatWait(300)).toBe('5:00');
    expect(formatWait(65)).toBe('1:05');
    expect(formatWait(9)).toBe('0:09');
  });
});

describe('labels', () => {
  it('formats taka with 2 decimals', () => {
    expect(formatTk(152.5)).toBe('Tk 152.50');
  });

  it('shows the rider first name and rating, or new rider', () => {
    expect(
      riderLabel(passenger({ rider_first_name: 'Nusrat', rider_rating: 4.5 })),
    ).toBe('Nusrat · ★ 4.5');
    expect(
      riderLabel(passenger({ rider_first_name: 'Tanvir', rider_rating: null })),
    ).toBe('Tanvir · new rider');
    expect(riderLabel(passenger())).toBe('Rider #3 · new rider');
  });

  it('links a stop to OpenStreetMap', () => {
    expect(mapLink({ lat: 23.78, lng: 90.41 })).toBe(
      'https://www.openstreetmap.org/?mlat=23.78&mlon=90.41#map=17/23.78/90.41',
    );
  });
});
