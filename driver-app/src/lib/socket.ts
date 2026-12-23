import { io, type Socket } from 'socket.io-client';
import type { Refresh } from './refresh';
import type { ChatMessage, Offer, OfferEnd, RideStatus } from './types';

/** What the API sends a driver (README §10). Every event is only a hint: REST is the truth. */
export interface DriverEvents {
  'ride:offer': (offer: Offer) => void;
  'ride:offer:withdrawn': (event: {
    offerId: number;
    rideId: number;
    reason: OfferEnd;
  }) => void;
  'ride:updated': (event: {
    rideId: number;
    status: RideStatus;
    version: number;
  }) => void;
  'ride:left': (event: { rideId: number }) => void;
  /** A rider asks to join, or answered an invite. */
  'join:updated': (event: { requestId: number }) => void;
  'ride:handover': (event: { rideId: number }) => void;
  'chat:message': (message: ChatMessage) => void;
}

interface DriverSocketOptions {
  /** The API's address; the socket is on the same host, outside /api/v1. */
  apiUrl: string;
  getToken: () => string | null;
  refresh: Refresh;
  /** true: connected. After every (re)connect the app reads its state again over REST. */
  onStatus: (connected: boolean) => void;
  events: DriverEvents;
  connect?: typeof io;
}

export interface DriverSocket {
  /** Follows one ride (null: none). Kept through reconnects. */
  follow(rideId: number | null): void;
  close(): void;
}

/** The first wait after the API refuses the socket or closes it; it doubles up to a minute. */
const RETRY_MS = 2_000;
const RETRY_MOST_MS = 60_000;

/**
 * The /driver socket. Socket.IO reconnects by itself after a lost connection. When the API
 * refuses the handshake (the access token has expired) or closes the socket, it does not: then
 * the token is refreshed through the same single refresh as the API calls, and this reconnects.
 */
export function openDriverSocket({
  apiUrl,
  getToken,
  refresh,
  onStatus,
  events,
  connect = io,
}: DriverSocketOptions): DriverSocket {
  const socket: Socket<DriverEvents> = connect(
    `${new URL(apiUrl).origin}/driver`,
    {
      auth: (send) => send({ token: getToken() }),
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
    },
  );
  let following: number | null = null;
  let closed = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;

  function connectLater(): void {
    if (closed) {
      return;
    }
    const wait = Math.min(RETRY_MS * 2 ** failures, RETRY_MOST_MS);
    failures += 1;
    clearTimeout(retry);
    retry = setTimeout(() => socket.connect(), wait);
  }

  async function refused(status: number | undefined): Promise<void> {
    if (status === 403) {
      return; // not a driver's login: asking again changes nothing
    }
    const token = getToken();
    if (status === 401 && token) {
      try {
        if ((await refresh(token)) === null) {
          return; // the login is over
        }
      } catch {
        // No connection right now: try again later.
      }
    }
    connectLater();
  }

  socket.on('connect', () => {
    failures = 0;
    onStatus(true);
    if (following !== null) {
      join(following); // the API forgets a socket's rides when it drops
    }
  });
  socket.on('disconnect', () => {
    onStatus(false);
    if (!socket.active) {
      connectLater(); // the API closed it: a new handshake says whether the login still holds
    }
  });
  socket.on('connect_error', (error) => {
    onStatus(false);
    if (!socket.active) {
      const data = (error as Error & { data?: { status?: number } }).data;
      void refused(data?.status);
    }
  });
  for (const [name, listener] of Object.entries(events)) {
    socket.on(name as keyof DriverEvents, listener as never);
  }

  function join(rideId: number): void {
    (socket as Socket).emit('ride:join', { rideId });
  }

  return {
    follow(rideId) {
      if (rideId === following) {
        return;
      }
      if (following !== null && socket.connected) {
        (socket as Socket).emit('ride:leave', { rideId: following });
      }
      following = rideId;
      if (rideId !== null && socket.connected) {
        join(rideId);
      }
    },
    close() {
      closed = true;
      clearTimeout(retry);
      socket.disconnect();
    },
  };
}
