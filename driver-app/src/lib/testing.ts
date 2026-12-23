import type { Store } from './session';
import type { JoinRequest, Offer, Passenger, Ride } from './types';

/** Test data for the unit tests in this folder. */

export function memoryStore(): Store & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
    items,
  };
}

export const passenger = (over: Partial<Passenger> = {}): Passenger => ({
  id: 1,
  rider_id: 3,
  status: 'CONFIRMED',
  seats: 1,
  ...over,
});

export const ride = (over: Partial<Ride> = {}): Ride => ({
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

export const offer = (over: Partial<Offer> = {}): Offer => ({
  offerId: 71,
  rideId: 31,
  priority: false,
  expiresAt: '2026-12-23T10:00:12Z',
  expiresInSeconds: 12,
  vehicleType: 'CAR',
  isShared: false,
  seatsFree: 3,
  destinationArea: { lat: 23.79, lng: 90.4 },
  tripDistanceKm: 5.2,
  predictedMinutes: 24,
  fareTk: 180,
  pickupDistanceKm: 0.8,
  pickupEtaSeconds: 170,
  ...over,
});

export const joinRequest = (over: Partial<JoinRequest> = {}): JoinRequest => ({
  id: 40,
  ride_id: 10,
  route_offer_id: null,
  rider_id: 4,
  driver_id: 5,
  initiated_by: 'RIDER',
  seats: 1,
  pickup: { lat: 23.78, lng: 90.4 },
  drop: { lat: 23.8, lng: 90.41 },
  distance_km: 2.4,
  quoted_fare_bdt: 90,
  status: 'PENDING',
  created_at: '2026-12-23T10:00:00Z',
  expires_at: '2026-12-23T10:00:12Z',
  ...over,
});
