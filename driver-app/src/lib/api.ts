import type {
  DriverProfile,
  DriverStatus,
  LoginResult,
  OpenRide,
  Point,
  Ride,
} from './types';

/** An error answer from the API: { success: false, error: { code, message } }. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ApiOptions {
  baseUrl: string;
  getToken: () => string | null;
  /** Called when a logged-in request gets 401: the token has expired. */
  onUnauthorized: () => void;
  fetchFn?: typeof fetch;
}

/** A new Idempotency-Key: crypto.randomUUID where the platform has it (https and localhost do). */
export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

interface ErrorBody {
  error?: { code?: string; message?: string };
}

/**
 * Every call the driver app makes. Answers come in the API's envelope
 * { success, message, data, meta }; this returns data, or throws ApiError.
 */
export function createApi({
  baseUrl,
  getToken,
  onUnauthorized,
  fetchFn = fetch,
}: ApiOptions) {
  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const token = getToken();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    // Accepting, booking, joining and paying need an Idempotency-Key (API README §8); other
    // writes ignore it. The same key on a retry makes the server answer without acting twice.
    if (method !== 'GET') {
      headers['Idempotency-Key'] = idempotencyKey ?? newIdempotencyKey();
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(
        0,
        'NETWORK',
        'Cannot reach the Bhorsha server. Check your connection.',
      );
    }

    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 401 && token) {
        onUnauthorized();
      }
      const error = (payload as ErrorBody | null)?.error;
      throw new ApiError(
        response.status,
        error?.code ?? 'ERROR',
        error?.message ?? `The server answered ${response.status}`,
      );
    }
    return (payload as { data: T } | null)?.data as T;
  }

  const ridePath = (rideId: number) => `/rides/${rideId}`;
  const seatPath = (rideId: number, passengerId: number) =>
    `${ridePath(rideId)}/passengers/${passengerId}`;

  return {
    login: (phone: string, password: string) =>
      request<LoginResult>('POST', '/auth/login', { phone, password }),
    me: () => request<DriverProfile>('GET', '/drivers/me'),
    setStatus: (status: DriverStatus) =>
      request<DriverProfile>('PATCH', '/drivers/me/status', { status }),
    sendLocation: (point: Point) =>
      request<DriverProfile>('PUT', '/drivers/me/location', point),
    openRides: () => request<OpenRide[]>('GET', '/rides/open'),
    // One key per ride: a double tap or a retry after a lost answer gets the first answer again.
    accept: (rideId: number) =>
      request<unknown>('POST', `${ridePath(rideId)}/accept`, undefined, `accept-ride-${rideId}`),
    myRides: () => request<Ride[]>('GET', '/rides/my?limit=10'),
    ride: (rideId: number) => request<Ride>('GET', ridePath(rideId)),
    arrive: (rideId: number) =>
      request<unknown>('POST', `${ridePath(rideId)}/arrive`),
    pickup: (rideId: number, passengerId: number, pin: string) =>
      request<unknown>('POST', `${seatPath(rideId, passengerId)}/pickup`, {
        pin,
      }),
    dropoff: (rideId: number, passengerId: number) =>
      request<unknown>('POST', `${seatPath(rideId, passengerId)}/dropoff`),
    noShow: (rideId: number, passengerId: number) =>
      request<unknown>('POST', `${seatPath(rideId, passengerId)}/no-show`),
    cancel: (rideId: number) =>
      request<Ride>('POST', `${ridePath(rideId)}/cancel`),
  };
}

export type Api = ReturnType<typeof createApi>;

/** The message to show for any error. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}
