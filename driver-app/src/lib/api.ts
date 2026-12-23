import { createKeyring } from './keyring';
import { fieldMessages, plainWords } from './messages';
import type {
  ChangeRecorded,
  ChatMessage,
  DriverProfile,
  DriverStatus,
  DropOff,
  Earnings,
  EmergencyContact,
  FloodReport,
  Handover,
  HeadingHome,
  JoinRequest,
  LoginResult,
  NewRouteOffer,
  OpenHandover,
  OpenRide,
  OtpPurpose,
  OtpSent,
  Page,
  Papers,
  PaperType,
  Payment,
  Place,
  Point,
  RefreshResult,
  Ride,
  RouteOffer,
  SharePrompt,
  SignUp,
  SosAnswer,
  Strike,
  Suspension,
  Vehicle,
  VehicleType,
} from './types';

/** An error answer from the API: { success: false, error: { code, message, details } }. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ApiOptions {
  baseUrl: string;
  getToken: () => string | null;
  /** Swaps an access token the API refused for a new one; null when the login is over. */
  refresh: (failedToken: string) => Promise<string | null>;
  fetchFn?: typeof fetch;
}

interface CallOptions {
  /** Logging in and signing up: no token is sent, and a 401 is an answer, not an expired login. */
  anonymous?: boolean;
  timeoutMs?: number;
}

const TIMEOUT_MS = 20_000;
/**
 * Shorter than the 30 seconds in which the API accepts the same refresh token again, so the next
 * try after a lost answer still works.
 */
const REFRESH_TIMEOUT_MS = 10_000;
/** A 2 MB photo over a slow connection. */
const UPLOAD_TIMEOUT_MS = 120_000;

interface Envelope {
  data?: unknown;
  meta?: { total?: number; nextCursor?: number | null };
  error?: { code?: string; message?: string; details?: unknown };
}

/** True when the API has decided: a retry of the same action is then a new action. */
function isDecided(status: number, body: Envelope | null): boolean {
  const stillRunning =
    status === 409 && /still running/.test(body?.error?.message ?? '');
  return status < 500 && !stillRunning;
}

/**
 * Every call the driver app makes. Answers come in the API's envelope
 * { success, message, data, meta }; this returns data, or throws ApiError.
 */
export function createApi({
  baseUrl,
  getToken,
  refresh,
  fetchFn = fetch,
}: ApiOptions) {
  const keys = createKeyring();

  async function send(
    method: string,
    path: string,
    body: unknown,
    token: string | null,
    key: string | null,
    timeoutMs: number,
  ): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    // Accepting, paying and the like need an Idempotency-Key (API README §8); other writes ignore it.
    if (key) {
      headers['Idempotency-Key'] = key;
    }
    const isForm = body instanceof FormData;
    if (body !== undefined && !isForm) {
      headers['Content-Type'] = 'application/json';
    }
    try {
      return await fetchFn(`${baseUrl}${path}`, {
        method,
        headers,
        body:
          body === undefined ? undefined : isForm ? body : JSON.stringify(body),
        // Without a limit, one hung call on a bad connection would block every refresh after it.
        signal: AbortSignal.timeout?.(timeoutMs),
      });
    } catch {
      throw new ApiError(
        0,
        'NETWORK',
        'Cannot reach Bhorsha. Check your connection.',
      );
    }
  }

  /** Sends the call; when the token has expired, refreshes it and sends the call once more. */
  async function call(
    method: string,
    path: string,
    body?: unknown,
    { anonymous = false, timeoutMs = TIMEOUT_MS }: CallOptions = {},
  ): Promise<Response> {
    const action = `${method} ${path} ${body instanceof FormData ? '(file)' : (JSON.stringify(body) ?? '')}`;
    const key = method === 'GET' || anonymous ? null : keys.keyFor(action);
    const token = anonymous ? null : getToken();

    let response = await send(method, path, body, token, key, timeoutMs);
    if (response.status === 401 && token) {
      const fresh = await refresh(token);
      if (fresh) {
        response = await send(method, path, body, fresh, key, timeoutMs);
      }
    }
    if (response.ok) {
      keys.answered(action);
      return response;
    }

    const payload = await envelopeOf(response);
    if (isDecided(response.status, payload)) {
      keys.answered(action);
    }
    const error = payload?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'ERROR',
      (error?.code === 'VALIDATION_FAILED' && fieldMessages(error.details)) ||
        (error?.message ?? `The server answered ${response.status}`),
      error?.details ?? null,
    );
  }

  async function envelopeOf(response: Response): Promise<Envelope | null> {
    return (await response.json().catch(() => null)) as Envelope | null;
  }

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: CallOptions,
  ): Promise<T> {
    const payload = await envelopeOf(await call(method, path, body, options));
    return payload?.data as T;
  }

  async function page<T>(path: string): Promise<Page<T>> {
    const payload = await envelopeOf(await call('GET', path));
    const items = (payload?.data ?? []) as T[];
    return { items, total: payload?.meta?.total ?? items.length };
  }

  const ridePath = (rideId: number) => `/rides/${rideId}`;
  const seatPath = (rideId: number, passengerId: number) =>
    `${ridePath(rideId)}/passengers/${passengerId}`;
  const anonymous = { anonymous: true };

  return {
    /* the login */
    login: (phone: string, password: string) =>
      request<LoginResult>(
        'POST',
        '/auth/login',
        { phone, password, deviceName: 'Bhorsha driver app' },
        anonymous,
      ),
    refreshLogin: (refreshToken: string) =>
      request<RefreshResult>(
        'POST',
        '/auth/refresh',
        { refreshToken },
        { anonymous: true, timeoutMs: REFRESH_TIMEOUT_MS },
      ),
    logout: () => request<unknown>('POST', '/auth/logout'),
    sendCode: (phone: string, purpose: OtpPurpose) =>
      request<OtpSent>('POST', '/auth/otp', { phone, purpose }, anonymous),
    signUp: (form: SignUp) =>
      request<unknown>(
        'POST',
        '/auth/register',
        { ...form, role: 'DRIVER' },
        anonymous,
      ),
    resetPassword: (phone: string, otp: string, newPassword: string) =>
      request<unknown>(
        'POST',
        '/auth/password/reset',
        { phone, otp, newPassword },
        anonymous,
      ),

    /* on the road */
    me: () => request<DriverProfile>('GET', '/drivers/me'),
    setStatus: (status: DriverStatus) =>
      request<DriverProfile>('PATCH', '/drivers/me/status', { status }),
    sendLocation: ({ lat, lng, accuracyM }: Point & { accuracyM?: number }) =>
      request<DriverProfile>('PUT', '/drivers/me/location', {
        lat,
        lng,
        accuracyM,
      }),
    openRides: () => request<OpenRide[]>('GET', '/rides/open'),
    accept: (rideId: number) =>
      request<unknown>('POST', `${ridePath(rideId)}/accept`),
    declineOffer: (offerId: number) =>
      request<unknown>('POST', `/dispatch/offers/${offerId}/decline`),
    headingHome: () => request<HeadingHome>('GET', '/drivers/me/heading-home'),
    startHeadingHome: (home: Place) =>
      request<unknown>('POST', '/drivers/me/heading-home', home),
    stopHeadingHome: () =>
      request<unknown>('DELETE', '/drivers/me/heading-home'),

    /* the ride */
    myRides: (pageNo = 1, limit = 10) =>
      page<Ride>(`/rides/my?page=${pageNo}&limit=${limit}`),
    arrive: (rideId: number) =>
      request<unknown>('POST', `${ridePath(rideId)}/arrive`),
    pickup: (rideId: number, passengerId: number, pin: string) =>
      request<unknown>('POST', `${seatPath(rideId, passengerId)}/pickup`, {
        pin,
      }),
    dropoff: (rideId: number, passengerId: number) =>
      request<DropOff>('POST', `${seatPath(rideId, passengerId)}/dropoff`),
    noShow: (rideId: number, passengerId: number) =>
      request<unknown>('POST', `${seatPath(rideId, passengerId)}/no-show`),
    cancel: (rideId: number) =>
      request<unknown>('POST', `${ridePath(rideId)}/cancel`),
    recordChange: (rideId: number, passengerId: number, changeTk: number) =>
      request<ChangeRecorded>(
        'POST',
        `${seatPath(rideId, passengerId)}/change`,
        { changeTk },
      ),
    rate: (rideId: number, riderId: number, score: number, comment?: string) =>
      request<unknown>('POST', '/ratings', {
        ride_id: rideId,
        ratee_id: riderId,
        score,
        comment,
      }),
    messages: (rideId: number, riderId: number, afterId = 0) =>
      request<ChatMessage[]>(
        'GET',
        `${ridePath(rideId)}/chat?rider_id=${riderId}&after_id=${afterId}`,
      ),
    sendMessage: (rideId: number, riderId: number, text: string) =>
      request<ChatMessage>('POST', `${ridePath(rideId)}/chat`, {
        text,
        rider_id: riderId,
      }),

    /* breakdown and handover */
    reportBreakdown: (rideId: number, point: Point, note?: string) =>
      request<Handover>('POST', `${ridePath(rideId)}/breakdown`, {
        ...point,
        note,
      }),
    handover: (rideId: number) =>
      request<Handover>('GET', `${ridePath(rideId)}/handover`),
    openHandovers: () => request<OpenHandover[]>('GET', '/handovers/open'),
    takeOver: (rideId: number) =>
      request<Handover>('POST', `${ridePath(rideId)}/handover/accept`),

    /* sharing */
    joinRequests: () => request<JoinRequest[]>('GET', '/join-requests/my'),
    acceptJoin: (requestId: number) =>
      request<JoinRequest>('POST', `/join-requests/${requestId}/accept`),
    declineJoin: (requestId: number) =>
      request<JoinRequest>('POST', `/join-requests/${requestId}/decline`),
    myRouteOffer: () => request<RouteOffer | null>('GET', '/route-offers/my'),
    publishRoute: (offer: NewRouteOffer) =>
      request<RouteOffer>('POST', '/route-offers', offer),
    withdrawRoute: (offerId: number) =>
      request<unknown>('DELETE', `/route-offers/${offerId}`),
    invite: (rideId: number, waitingRideId: number) =>
      request<JoinRequest>('POST', `${ridePath(rideId)}/invites`, {
        waitingRideId,
      }),
    askToShare: (rideId: number) =>
      request<SharePrompt>('POST', `${ridePath(rideId)}/share-prompt`),
    sharePrompt: (rideId: number) =>
      request<SharePrompt>('GET', `${ridePath(rideId)}/share-prompt`),

    /* safety and floods */
    sos: (point: Point | null, rideId: number | null) =>
      rideId === null
        ? request<SosAnswer>('POST', '/sos', point ?? {})
        : request<SosAnswer>('POST', `${ridePath(rideId)}/sos`, point ?? {}),
    floodsNear: (point: Point) =>
      request<FloodReport[]>(
        'GET',
        `/flood-reports/nearby?lat=${point.lat}&lng=${point.lng}&radius_km=5`,
      ),
    reportFlood: (point: Point, note?: string) =>
      request<FloodReport>('POST', '/flood-reports', { ...point, note }),
    voteFlood: (reportId: number, vote: 'CONFIRM' | 'DENY', point: Point) =>
      request<FloodReport>('POST', `/flood-reports/${reportId}/votes`, {
        ...point,
        vote,
      }),

    /* papers and vehicles */
    papers: () => request<Papers>('GET', '/drivers/me/documents'),
    uploadPaper: (type: PaperType, vehicleId: number | null, file: File) => {
      const form = new FormData();
      form.set('type', type);
      if (vehicleId !== null) {
        form.set('vehicle_id', String(vehicleId));
      }
      form.set('file', file);
      return request<unknown>('POST', '/drivers/me/documents', form, {
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
    },
    paperFile: async (documentId: number): Promise<Blob> =>
      (await call('GET', `/driver-documents/${documentId}/file`)).blob(),
    vehicles: async () => (await page<Vehicle>('/vehicles/my?limit=50')).items,
    addVehicle: (type: VehicleType, regNo: string) =>
      request<Vehicle>('POST', '/vehicles', { type, regNo }),
    changePlate: (vehicleId: number, regNo: string) =>
      request<Vehicle>('PATCH', `/vehicles/${vehicleId}`, { regNo }),
    removeVehicle: (vehicleId: number) =>
      request<unknown>('DELETE', `/vehicles/${vehicleId}`),

    /* money */
    earnings: async (
      period: { from?: string; to?: string },
      cursor?: number,
    ): Promise<{ earnings: Earnings; nextCursor: number | null }> => {
      const query = new URLSearchParams({ limit: '20' });
      if (period.from) query.set('from', period.from);
      if (period.to) query.set('to', period.to);
      if (cursor) query.set('cursor', String(cursor));
      const payload = await envelopeOf(
        await call('GET', `/drivers/me/earnings?${query}`),
      );
      return {
        earnings: payload?.data as Earnings,
        nextCursor: payload?.meta?.nextCursor ?? null,
      };
    },
    settleDues: (amountTk?: number) =>
      request<Payment>('POST', '/drivers/me/dues/settle', {
        amountTk,
        returnTo: 'DRIVER_APP',
      }),
    myPayments: async () =>
      (await page<Payment>('/payments/my?limit=50')).items,
    confirmPayment: (paymentId: number, status?: string) =>
      request<Payment>('POST', `/payments/${paymentId}/confirm`, { status }),

    /* account */
    emergencyContact: () =>
      request<EmergencyContact | null>('GET', '/users/me/emergency-contact'),
    saveEmergencyContact: (contact: {
      name: string;
      phone: string;
      relation?: string;
    }) =>
      request<EmergencyContact>('PUT', '/users/me/emergency-contact', contact),
    removeEmergencyContact: () =>
      request<unknown>('DELETE', '/users/me/emergency-contact'),
    suspensions: async () =>
      (await page<Suspension>('/users/me/suspensions?limit=20')).items,
    strikes: async () => (await page<Strike>('/strikes/my?limit=50')).items,
    appeal: (strikeId: number, statement: string) =>
      request<unknown>('POST', `/strikes/${strikeId}/appeals`, { statement }),
  };
}

export type Api = ReturnType<typeof createApi>;

/** The message to show for any error, in words for a driver. */
export function messageOf(error: unknown): string {
  return error instanceof Error
    ? plainWords(error.message)
    : 'Something went wrong';
}
