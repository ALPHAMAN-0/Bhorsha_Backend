/** The API's shapes, as the driver app reads them (bhorsha/src/modules). */

export interface Point {
  lat: number;
  lng: number;
}

/** A place to go to, with the name to show for it. */
export interface Place extends Point {
  label: string;
}

export type VehicleType = 'BIKE' | 'CAR' | 'CNG';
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

/* ------------------------------------------------------------- the login */

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  user: { id: number; fullName: string; role: string };
}

export interface RefreshResult {
  accessToken: string;
  refreshToken: string;
}

export type OtpPurpose = 'SIGN_UP' | 'PASSWORD_RESET';

/** POST /auth/otp: the same answer whether or not the phone has an account. */
export interface OtpSent {
  sentTo: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

export interface SignUp {
  fullName: string;
  phone: string;
  email?: string;
  password: string;
  otp: string;
  licenceNo: string;
}

/* --------------------------------------------------------- ride requests */

/** One offer from dispatch: what a driver may know before accepting (FR-MA-2). */
export interface Offer {
  offerId: number;
  rideId: number;
  /** Another driver cancelled: this rider is served first. */
  priority: boolean;
  expiresAt: string;
  expiresInSeconds: number;
  vehicleType: string;
  isShared: boolean;
  seatsFree: number;
  /** The drop-off rounded to about 1 km, never the address. */
  destinationArea: Point;
  tripDistanceKm: number;
  predictedMinutes: number | null;
  fareTk: number;
  pickupDistanceKm: number;
  pickupEtaSeconds: number;
}

/** GET /rides/open. With dispatch on, the only item is the driver's own offer. */
export interface OpenRide {
  rideId: number;
  vehicleType: string;
  isShared: boolean;
  seatsFree: number;
  fareTk: number;
  distanceKm: number;
  offer?: Offer;
}

export type OfferEnd = 'EXPIRED' | 'TAKEN' | 'CANCELLED' | 'NO_DRIVERS';

/* ----------------------------------------------------------------- rides */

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
  dropped_at?: string | null;
  /** Once dropped off: cash_bdt is what the driver takes by hand. */
  payment?: {
    cash_bdt: number;
    bkash_bdt: number;
    credit_used_bdt: number;
    fees_bdt: number;
  };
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
  vehicle_id?: number | null;
  cancel_reason: string | null;
  created_at?: string;
  completed_at?: string | null;
  cancelled_at?: string | null;
  passengers: Passenger[];
}

/** How a fare was paid. cashToCollectTk is what the driver takes from the rider now. */
export interface Settlement {
  method: string;
  fareTk: number;
  commissionTk: number;
  paidByBkashTk: number;
  creditUsedTk: number;
  feesCollectedTk: number;
  cashToCollectTk: number;
  overpaidTk: number;
}

/** POST /rides/:id/passengers/:pid/dropoff. The amounts come only in this answer. */
export interface DropOff {
  rideId: number;
  rideStatus: RideStatus;
  passengerId: number;
  fareTk: number;
  droppedAt: string;
  jamProtectionTk: number;
  payment: Settlement;
}

export interface ChangeRecorded {
  changeTk: number;
  /** False when change was already recorded for this seat: the first amount stands. */
  recorded: boolean;
}

export interface ChatMessage {
  id: number;
  ride_id: number;
  rider_id: number;
  from: 'RIDER' | 'DRIVER';
  sender_first_name: string;
  text: string;
  /** A phone number or email was hidden from it. */
  masked: boolean;
  sent_at: string;
}

/* ------------------------------------------------ breakdown and handover */

export type HandoverStatus = 'NONE' | 'WAITING' | 'TAKEN' | 'FAILED';

export interface HandoverLeg {
  leg_no: number;
  driver_id: number;
  started_at: string;
  broke_down_at: string | null;
  breakdown: Point | null;
  note: string | null;
}

export interface Handover {
  ride_id: number;
  ride_status: RideStatus;
  handover_status: HandoverStatus;
  deadline: string | null;
  seconds_left: number | null;
  legs: HandoverLeg[];
  /** Only in the answer to the breakdown report. */
  drivers_told?: number;
}

export interface OpenHandover {
  ride_id: number;
  vehicle_type: string;
  breakdown: Point;
  distance_m: number;
}

/* --------------------------------------------------------------- sharing */

export type JoinRequestStatus = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';

/** A rider asking to join (RIDER), or an invite the driver sent (DRIVER). */
export interface JoinRequest {
  id: number;
  ride_id: number | null;
  route_offer_id: number | null;
  rider_id: number;
  rider_first_name?: string;
  rider_rating?: number | null;
  driver_id: number;
  initiated_by: 'RIDER' | 'DRIVER';
  seats: number;
  pickup: Point;
  drop: Point;
  distance_km: number;
  quoted_fare_bdt: number;
  status: JoinRequestStatus;
  created_at: string;
  expires_at: string;
  /** Only when the matcher made the request (R10). */
  match?: {
    added_minutes: number;
    pickup_eta_minutes: number;
    arrival_eta_minutes: number;
    co_riders: number;
    extra_stops: number;
  };
}

export interface RouteOffer {
  id: number;
  vehicleType: string;
  toLat: number;
  toLng: number;
  seatsOffered: number;
  status: string;
  expiresAt: string;
}

export interface NewRouteOffer {
  vehicleId: number;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  seatsOffered: number;
  validForMinutes: number;
}

export interface SharePrompt {
  id: number;
  ride_id: number;
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';
  solo_fare_tk: number;
  shared_fare_tk: number;
  saving_tk: number;
  seconds_left: number;
}

/* -------------------------------------------- heading home, floods, SOS */

export interface HeadingHome {
  active: {
    lat: number;
    lng: number;
    label: string | null;
    expires_at: string;
  } | null;
  uses_today: number;
  uses_left: number;
}

export interface FloodReport {
  id: number;
  lat: number;
  lng: number;
  note: string | null;
  confirmed: boolean;
  confirmations: number;
  confirmations_needed: number;
  denials: number;
  mine: boolean;
  my_vote: 'CONFIRM' | 'DENY' | null;
  voting_open: boolean;
  distance_m: number | null;
  created_at: string;
  expires_at: string;
}

export interface SosAnswer {
  id: number;
  sms: { status: 'SENT' | 'FAILED' | 'NO_CONTACT'; to: string | null };
  tracking_url: string;
}

/* --------------------------------------------------- papers and vehicles */

export type PaperType =
  | 'DRIVING_LICENCE'
  | 'NATIONAL_ID'
  | 'VEHICLE_REGISTRATION'
  | 'FITNESS_CERTIFICATE'
  | 'TAX_TOKEN';

export type PaperStatus = 'MISSING' | 'PENDING' | 'APPROVED' | 'REJECTED';

export interface PaperItem {
  type: PaperType;
  vehicle_id: number | null;
  status: PaperStatus;
  document_id: number | null;
  review_note: string | null;
}

/** What was sent for a paper. */
export interface PaperFile {
  id: number;
  file_name: string;
  content_type: string;
  uploaded_at: string;
  reviewed_at: string | null;
}

export interface Papers {
  approved: number;
  required: number;
  checklist: PaperItem[];
  documents: PaperFile[];
}

export interface Vehicle {
  id: number;
  type: VehicleType;
  regNo: string;
  seats: number;
}

/* ----------------------------------------------------------------- money */

export interface LedgerEntry {
  id: number;
  kind: string;
  account: string;
  /** Positive: in the driver's favour. Negative: against them. */
  amountTk: number;
  createdAt: string;
}

export interface RideEarnings {
  cancellationFeesEarnedTk: number;
  cancellationFeeCount: number;
  cashFaresCollectedTk: number;
  cashRideCount: number;
  cashCommissionTk: number;
  jamProtectionTk: number;
  netCashEarningsTk: number;
}

export interface Earnings {
  duesTk: number;
  earningsTk: number;
  /** Positive: Bhorsha owes the driver. Negative: the driver owes Bhorsha. */
  netTk: number;
  duesLimitTk: number;
  canGoOnline: boolean;
  rideEarnings: RideEarnings;
  entries: LedgerEntry[];
}

export type PaymentStatus =
  'PENDING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'REFUNDED';

export interface Payment {
  id: number;
  purpose: string;
  status: PaymentStatus;
  amountTk: number;
  checkoutUrl: string | null;
  providerRef: string | null;
  failureReason: string | null;
  expiresAt: string;
  createdAt: string;
}

/* --------------------------------------------------------------- account */

export interface EmergencyContact {
  name: string;
  phone: string;
  relation: string | null;
}

export interface Suspension {
  id: number;
  reason: string;
  strikeCount: number;
  startsAt: string;
  endsAt: string;
  liftedAt: string | null;
  liftedReason: string | null;
  active: boolean;
}

export interface Strike {
  id: number;
  reason: string;
  /** An ACTIVE strike past its expires_at no longer counts. */
  status: 'ACTIVE' | 'REVOKED' | 'OVERTURNED';
  issued_at: string;
  expires_at: string;
  appeal: Appeal | null;
}

export interface Appeal {
  id: number;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
  statement: string;
  decision_reason: string | null;
  created_at: string;
}

/** A page of a list, with how many there are in all. */
export interface Page<T> {
  items: T[];
  total: number;
}
