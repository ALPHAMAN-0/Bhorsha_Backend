/** The API's shapes, as the driver app reads them (bhorsha/src/modules). */

export interface Point {
  lat: number;
  lng: number;
}

export type DriverStatus = 'ONLINE' | 'OFFLINE';

export interface DriverProfile {
  userId: number;
  licenceNo: string;
  verification: 'PENDING' | 'VERIFIED' | 'REJECTED';
  rejectionReason: string | null;
  status: DriverStatus;
  lastLat: number | null;
  lastLng: number | null;
  lastLocationAt: string | null;
  user?: { fullName: string };
}

export interface LoginResult {
  accessToken: string;
  user: { id: number; fullName: string; role: string };
}

/** GET /rides/open: a request the driver can accept. */
export interface OpenRide {
  rideId: number;
  vehicleType: string;
  isShared: boolean;
  seatsFree: number;
  fareTk: number;
  distanceKm: number;
}

export type PassengerStatus =
  'CONFIRMED' | 'PICKED_UP' | 'DROPPED' | 'CANCELLED' | 'NO_SHOW';

/** One seat on a ride, as the ride's driver sees it. */
export interface Passenger {
  id: number;
  rider_id: number;
  status: PassengerStatus;
  seats: number;
  rider_first_name?: string;
  rider_rating?: number | null;
  origin?: string | null;
  destination?: string | null;
  pickup?: Point;
  drop?: Point;
  distance_km?: number;
  fare_bdt?: number;
  arrived_at?: string | null;
}

export type RideStatus =
  | 'REQUESTED'
  | 'ACCEPTED'
  | 'ARRIVED'
  | 'IN_PROGRESS'
  | 'AWAITING_HANDOVER'
  | 'COMPLETED'
  | 'CANCELLED';

export interface Ride {
  id: number;
  status: RideStatus;
  vehicle_type: string;
  is_shared: boolean;
  seats_free: number;
  driver_id: number | null;
  cancel_reason: string | null;
  passengers: Passenger[];
}
