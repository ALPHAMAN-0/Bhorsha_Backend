import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

export type SocketKind = 'driver' | 'rider' | 'ops';

/** What the service needs of a Socket.IO namespace (a real Namespace fits). */
export interface Emitter {
  to(room: string): { emit(event: string, payload: unknown): unknown };
}

/** The one default city of README §10: ops sockets join ops:{city}. */
export const DEFAULT_CITY = 'dhaka';
export const rideRoom = (rideId: number) => `ride:${rideId}`;
export const driverRoom = (driverId: number) => `driver:${driverId}`;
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
        this.rideUpdated(rideId, ride.status, Number(ride.version));
      }
    } catch (error) {
      this.logger.warn(`ride:updated for ride ${rideId} not sent: ${(error as Error).message}`);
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

  private emit(kind: SocketKind, room: string, event: string, payload: unknown): void {
    try {
      this.namespaces[kind]?.to(room).emit(event, payload);
    } catch (error) {
      this.logger.warn(`${event} to ${kind} ${room} failed: ${(error as Error).message}`);
    }
  }
}
