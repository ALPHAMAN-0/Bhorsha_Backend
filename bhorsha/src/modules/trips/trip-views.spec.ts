import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import {
  type PassengerRow,
  type RideRow,
  straightLineMeters,
  toPassengerView,
  toRideView,
  tripMeters,
} from './trip-views.js';

const seatOfC: PassengerRow = {
  id: 31,
  ride_id: 8,
  rider_id: 12,
  join_request_id: 4,
  seats: 1,
  status: 'PICKED_UP',
  pickup_lat: '23.780000',
  pickup_lng: '90.410000',
  drop_lat: '23.750000',
  drop_lng: '90.390000',
  distance_m: 4250,
  locked_fare_paisa: 9000,
  ceiling_paisa: 12000,
  pricing_snapshot: { destinationLabel: 'Dhanmondi 27' },
  pickup_pin: '4821',
  arrived_at: null,
  picked_up_at: null,
  dropped_at: null,
  cancelled_at: null,
  created_at: new Date('2026-12-05T06:00:00Z'),
  rider_first_name: 'Nusrat',
  rider_rating: 4.5,
};

const ride = { driver_id: 20 };
const rider = (id: number): AuthUser => ({
  id,
  role: Role.RIDER,
  suspendedUntil: null,
});

describe('toPassengerView', () => {
  it('shows a co-rider only the first name and rating', () => {
    const view = toPassengerView(seatOfC, ride, rider(11));

    expect(view).toEqual({
      id: 31,
      rider_id: 12,
      status: 'PICKED_UP',
      seats: 1,
      rider_first_name: 'Nusrat',
      rider_rating: 4.5,
    });
  });

  it('never shows a phone number, even if the row has one', () => {
    const row = { ...seatOfC, phone: '+8801711111111' } as PassengerRow;

    expect(toPassengerView(row, ride, rider(12))).not.toHaveProperty('phone');
    expect(toPassengerView(row, ride, rider(20))).not.toHaveProperty('phone');
  });

  it('shows the rider their own name and rating with the stops, fare and PIN', () => {
    const view = toPassengerView(seatOfC, ride, rider(12));

    expect(view).toMatchObject({
      rider_first_name: 'Nusrat',
      rider_rating: 4.5,
      destination: 'Dhanmondi 27',
      fare_bdt: 90,
      arrived_at: null,
      pickup_pin: '4821',
    });
  });

  it('says how a finished seat was paid to its rider, the driver and staff, not to a co-rider', () => {
    const paid = {
      ...seatOfC,
      status: 'DROPPED',
      dropped_at: new Date('2026-12-05T06:30:00Z'),
      payment: { paidByBkashPaisa: 4000, creditUsedPaisa: 1500, feesCollectedPaisa: 2000 },
    };
    // Tk 90 fare - 40 by bKash - 15 credit + 20 old fee: the driver takes Tk 55.
    const payment = { cash_bdt: 55, bkash_bdt: 40, credit_used_bdt: 15, fees_bdt: 20 };

    expect(toPassengerView(paid, ride, rider(12))).toMatchObject({ payment, dropped_at: paid.dropped_at });
    expect(toPassengerView(paid, ride, { ...rider(20), role: Role.DRIVER })).toMatchObject({ payment });
    expect(toPassengerView(paid, ride, { ...rider(1), role: Role.SUPPORT })).toMatchObject({ payment });
    expect(toPassengerView(paid, ride, rider(11))).not.toHaveProperty('payment');
    expect(toPassengerView(seatOfC, ride, rider(12))).not.toHaveProperty('payment');
  });

  it('shows a null rating for a rider nobody has rated yet', () => {
    const view = toPassengerView(
      { ...seatOfC, rider_rating: null },
      ride,
      rider(11),
    );

    expect(view.rider_rating).toBeNull();
  });

  it('adds no rider details when the row has none', () => {
    const { rider_first_name, rider_rating, ...bare } = seatOfC;

    const view = toPassengerView(bare, ride, rider(11));

    expect(view).not.toHaveProperty('rider_first_name');
    expect(view).not.toHaveProperty('rider_rating');
    expect([rider_first_name, rider_rating]).toEqual(['Nusrat', 4.5]);
  });
});

describe('toRideView', () => {
  const shared = { id: 8, driver_id: 20, vehicle_id: 5, status: 'ACCEPTED' } as RideRow;
  const karim = { ride_id: 8, first_name: 'Karim', rating: 4.8, reg_no: 'DHAKA METRO-GA-11-2233' };

  it('tells everyone on the ride who drives it and in what', () => {
    const other = { ...karim, ride_id: 9, first_name: 'Someone' };

    expect(toRideView(shared, [seatOfC], rider(12), [other, karim])).toMatchObject({
      driver_first_name: 'Karim',
      driver_rating: 4.8,
      vehicle_reg_no: 'DHAKA METRO-GA-11-2233',
      passengers: [{ id: 31 }],
    });
  });

  it('has no driver details while nobody drives it', () => {
    expect(toRideView({ ...shared, driver_id: null }, [seatOfC], rider(12))).toMatchObject({
      driver_first_name: null,
      driver_rating: null,
      vehicle_reg_no: null,
    });
  });
});

describe('tripMeters', () => {
  const dhanmondi = { lat: 23.7465, lng: 90.376 };
  const airport = { lat: 23.8513, lng: 90.4086 };
  const straight = straightLineMeters(dhanmondi, airport);

  it('uses the straight line when the rider gives no route distance', () => {
    expect(tripMeters(undefined, dhanmondi, airport)).toBe(straight);
  });

  it('keeps a route distance longer than the straight line', () => {
    expect(tripMeters(18.4, dhanmondi, airport)).toBe(18_400);
    expect(straight).toBeLessThan(18_400);
  });

  it('raises a route distance shorter than the straight line to it', () => {
    // About 12 km apart: booking it as 0.5 km would lock in the base fare only.
    expect(straight).toBeGreaterThan(11_000);
    expect(tripMeters(0.5, dhanmondi, airport)).toBe(straight);
  });

  it('gives 0 for two stops at the same place, even with a route distance', () => {
    expect(tripMeters(5, dhanmondi, dhanmondi)).toBe(0);
    expect(tripMeters(undefined, dhanmondi, dhanmondi)).toBe(0);
  });
});
