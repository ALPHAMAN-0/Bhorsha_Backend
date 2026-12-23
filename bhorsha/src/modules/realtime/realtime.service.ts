import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

export type SocketKind = 'driver' | 'rider' | 'ops';

/** What the service needs of a Socket.IO namespace (a real Namespace fits). */
export interface Emitter {
  to(room: string): { emit(event: string, payload: unknown): unknown };
  /** The sockets in a room, on every API instance (a real Namespace fits). Optional for fakes. */
  in?(room: string): { fetchSockets(): Promise<RoomMember[]> };
}

/** A socket in a ride room, local or on another instance (Socket.IO's RemoteSocket fits). */
export interface RoomMember {
  data: { user?: { id: number } };
  leave(room: string): unknown;
  emit(event: string, payload: unknown): unknown;
}

const TERMINAL = new Set(['COMPLETED', 'CANCELLED']);
/** The ride's driver and the riders whose seat is live: the same rule as RideAccessService. */
const MEMBERS_SQL = `
SELECT r.status, r.driver_id AS "driverId",
       COALESCE((SELECT array_agg(p.rider_id) FROM ride_passengers p
                  WHERE p.ride_id = r.id AND p.status IN ('CONFIRMED', 'PICKED_UP')), '{}') AS riders
  FROM rides r
 WHERE r.id = $1`;

/** The one default city of README §10: ops sockets join ops:{city}. */
export const DEFAULT_CITY = 'dhaka';
export const rideRoom = (rideId: number) => `ride:${rideId}`;
export const driverRoom = (driverId: number) => `driver:${driverId}`;
/** A rider's own room: what is for them alone, like their chat thread (R14). */
export const riderRoom = (riderId: number) => `rider:${riderId}`;
export const opsRoom = (city: string = DEFAULT_CITY) => `ops:${city}`;

export interface RideUpdatedEvent {
  rideId: number;
  status: string;
  /** Clients drop an event whose version is not newer than the one they hold. */
  version: number;
  at: string;
}

export interface DriverLocationEvent {
  driverId: number;
  rideId: number | null;
  lat: number;
  lng: number;
  at: string;
}

/**
 * Sends the socket events (README §10). Events are only hints: the ride version tells a client
 * whether it is behind, and it then reads GET /rides/:id. Commands never come through here.
 * A failing socket never breaks the request that caused the event.
 */
@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);
  private readonly namespaces: Partial<Record<SocketKind, Emitter>> = {};

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /** Called by each gateway when its namespace starts. */
  register(kind: SocketKind, namespace: Emitter): void {
    this.namespaces[kind] = namespace;
  }

  /** `ride:updated`: to the ride's room in the rider and driver namespaces, and to ops. */
  rideUpdated(rideId: number, status: string, version: number): void {
    this.announce(rideId, status, version);
    void this.pruneRideRoom(rideId); // joins are checked once: here the members are checked again
  }

  private announce(rideId: number, status: string, version: number): void {
    const event: RideUpdatedEvent = { rideId, status, version, at: new Date().toISOString() };
    this.emit('rider', rideRoom(rideId), 'ride:updated', event);
    this.emit('driver', rideRoom(rideId), 'ride:updated', event);
    this.emit('ops', opsRoom(), 'ride:updated', event);
  }

  /**
   * The one line the ride state changes call after their commit. It reads the new status and
   * version, so the callers need not return them. Never throws and never needs awaiting.
   */
  async rideChanged(rideId: number): Promise<void> {
    try {
      const [ride]: { status: string; version: number }[] = await this.dataSource.query(
        'SELECT status, version FROM rides WHERE id = $1',
        [rideId],
      );
      if (ride) {
        this.announce(rideId, ride.status, Number(ride.version));
      }
      await this.pruneRideRoom(rideId);
    } catch (error) {
      this.logger.warn(`ride:updated for ride ${rideId} not sent: ${(error as Error).message}`);
    }
  }

  /**
   * Makes the sockets in `ride:{id}` that no longer belong leave it: a rider whose seat was cancelled,
   * dropped off or marked no-show while the shared ride goes on, a replaced driver, everyone once the
   * ride is over. Each gets `ride:left` as a hint. If the database cannot answer, nobody is removed.
   * Never throws.
   */
  async pruneRideRoom(rideId: number): Promise<void> {
    try {
      const room = rideRoom(rideId);
      const members: RoomMember[] = [];
      for (const kind of ['rider', 'driver'] as const) {
        members.push(...((await this.namespaces[kind]?.in?.(room).fetchSockets()) ?? []));
      }
      if (members.length === 0) {
        return;
      }
      const [row]: { status: string; driverId: number | null; riders: number[] | null }[] = await this.dataSource.query(
        MEMBERS_SQL,
        [rideId],
      );
      const allowed = new Set<number>();
      if (row && !TERMINAL.has(row.status)) {
        if (row.driverId !== null) {
          allowed.add(Number(row.driverId));
        }
        for (const rider of row.riders ?? []) {
          allowed.add(Number(rider));
        }
      }
      await Promise.allSettled(
        members
          .filter((socket) => !allowed.has(Number(socket.data.user?.id)))
          .map(async (socket) => {
            await socket.leave(room);
            socket.emit('ride:left', { rideId });
          }),
      );
    } catch (error) {
      this.logger.warn(`Room of ride ${rideId} not checked: ${(error as Error).message}`);
    }
  }

  /**
   * `driver:location` to the room of each active ride of the driver (the riders get the driver's
   * position only, nothing about other riders) and one to ops.
   */
  driverLocation(driverId: number, rideIds: number[], lat: number, lng: number, at: Date = new Date()): void {
    const base = { driverId, lat, lng, at: at.toISOString() };
    for (const rideId of rideIds) {
      const event: DriverLocationEvent = { ...base, rideId };
      this.emit('rider', rideRoom(rideId), 'driver:location', event);
    }
    this.emit('ops', opsRoom(), 'driver:location', { ...base, rideId: rideIds[0] ?? null });
  }

  /** `ride:offer` to the driver's own room (S10 dispatch uses it; the payload is the offer). */
  offerToDriver(driverId: number, payload: Record<string, unknown>): void {
    this.emit('driver', driverRoom(driverId), 'ride:offer', payload);
  }

  /**
   * `ride:offer:withdrawn` to the driver's own room: an offer closed without their answer (it ran
   * out, another driver took the ride, the rider cancelled, or nobody was found). A hint only.
   */
  offerWithdrawn(driverId: number, payload: Record<string, unknown>): void {
    this.emit('driver', driverRoom(driverId), 'ride:offer:withdrawn', payload);
  }

  /**
   * `ride:handover` to the driver's own room: a ride broke down nearby and they may take it over
   * (R13). A hint: GET /handovers/open lists what is still open, and the first to accept wins.
   */
  handoverToDriver(driverId: number, payload: Record<string, unknown>): void {
    this.emit('driver', driverRoom(driverId), 'ride:handover', payload);
  }

  /** `sos:alert` to ops the moment an SOS is sent (R15, FR-TR-5): before the email and the SMS go out. */
  sosAlert(alert: { id: number; userId: number; rideId: number | null; lat: number | null; lng: number | null; at: string }): void {
    this.emit('ops', opsRoom(), 'sos:alert', alert);
  }

  /**
   * `join:updated` to the rider and the driver of a join request or invite: it was made or answered,
   * and one of them has only seconds to answer. A hint: GET /join-requests/my has the rest.
   */
  joinRequestChanged(requestId: number, riderId: number, driverId: number): void {
    this.emit('rider', riderRoom(riderId), 'join:updated', { requestId });
    this.emit('driver', driverRoom(driverId), 'join:updated', { requestId });
  }

  /**
   * `chat:message` to the two people of a chat thread (R14): the rider's own room and the driver's.
   * Never to the ride's room, so co-riders on a shared ride do not see it. A hint: GET
   * /rides/:id/chat is the record.
   */
  chatMessage(riderId: number, driverId: number | null, payload: Record<string, unknown>): void {
    this.emit('rider', riderRoom(riderId), 'chat:message', payload);
    if (driverId !== null) {
      this.emit('driver', driverRoom(driverId), 'chat:message', payload);
    }
  }

  private emit(kind: SocketKind, room: string, event: string, payload: unknown): void {
    try {
      this.namespaces[kind]?.to(room).emit(event, payload);
    } catch (error) {
      this.logger.warn(`${event} to ${kind} ${room} failed: ${(error as Error).message}`);
    }
  }
}
