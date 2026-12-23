import type { DataSource } from 'typeorm';
import { type Emitter, RealtimeService } from './realtime.service.js';

/** A fake namespace that remembers what was sent to which room. */
function fakeNamespace() {
  const sent: { room: string; event: string; payload: any }[] = [];
  const namespace: Emitter = {
    to: (room) => ({ emit: (event, payload) => void sent.push({ room, event, payload }) }),
  };
  return { namespace, sent };
}

function setup(query: unknown = vi.fn().mockResolvedValue([])) {
  const service = new RealtimeService({ query } as unknown as DataSource);
  const rider = fakeNamespace();
  const driver = fakeNamespace();
  const ops = fakeNamespace();
  service.register('rider', rider.namespace);
  service.register('driver', driver.namespace);
  service.register('ops', ops.namespace);
  return { service, rider: rider.sent, driver: driver.sent, ops: ops.sent, query: query as ReturnType<typeof vi.fn> };
}

describe('RealtimeService.rideUpdated', () => {
  it('sends the status and version to the ride room of riders and drivers, and to ops', () => {
    const { service, rider, driver, ops } = setup();
    service.rideUpdated(8, 'ACCEPTED', 3);
    const expected = { rideId: 8, status: 'ACCEPTED', version: 3, at: expect.any(String) };
    expect(rider).toEqual([{ room: 'ride:8', event: 'ride:updated', payload: expected }]);
    expect(driver).toEqual([{ room: 'ride:8', event: 'ride:updated', payload: expected }]);
    expect(ops).toEqual([{ room: 'ops:dhaka', event: 'ride:updated', payload: expected }]);
  });
});

describe('RealtimeService.rideChanged', () => {
  it('reads the new status and version and sends them', async () => {
    const { service, rider, query } = setup(vi.fn().mockResolvedValue([{ status: 'ARRIVED', version: '4' }]));
    await service.rideChanged(8);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM rides'), [8]);
    expect(rider[0].payload).toMatchObject({ rideId: 8, status: 'ARRIVED', version: 4 });
  });

  it('sends nothing for a ride that is gone', async () => {
    const { service, rider } = setup();
    await service.rideChanged(8);
    expect(rider).toEqual([]);
  });

  it('never throws when the database fails', async () => {
    const { service } = setup(vi.fn().mockRejectedValue(new Error('db down')));
    await expect(service.rideChanged(8)).resolves.toBeUndefined();
  });
});

describe('RealtimeService.joinRequestChanged', () => {
  it('tells the rider and the driver in their own rooms, and nobody else', () => {
    const { service, rider, driver, ops } = setup();
    service.joinRequestChanged(5, 12, 20);
    expect(rider).toEqual([{ room: 'rider:12', event: 'join:updated', payload: { requestId: 5 } }]);
    expect(driver).toEqual([{ room: 'driver:20', event: 'join:updated', payload: { requestId: 5 } }]);
    expect(ops).toEqual([]);
  });
});

describe('RealtimeService.driverLocation', () => {
  const at = new Date('2026-12-08T10:00:00.000Z');

  it('goes to the room of each active ride of the driver and once to ops', () => {
    const { service, rider, ops, driver } = setup();
    service.driverLocation(5, [8, 9], 23.78, 90.4, at);
    expect(rider.map((e) => e.room)).toEqual(['ride:8', 'ride:9']);
    expect(rider[0]).toEqual({
      room: 'ride:8',
      event: 'driver:location',
      payload: { driverId: 5, rideId: 8, lat: 23.78, lng: 90.4, at: at.toISOString() },
    });
    expect(ops).toEqual([
      {
        room: 'ops:dhaka',
        event: 'driver:location',
        payload: { driverId: 5, rideId: 8, lat: 23.78, lng: 90.4, at: at.toISOString() },
      },
    ]);
    expect(driver).toEqual([]); // a driver does not get their own position back
  });

  it('with no active ride goes to ops only, with rideId null', () => {
    const { service, rider, ops } = setup();
    service.driverLocation(5, [], 23.78, 90.4, at);
    expect(rider).toEqual([]);
    expect(ops[0].payload.rideId).toBeNull();
  });

  it('carries nothing but the driver position (no rider data)', () => {
    const { service, rider } = setup();
    service.driverLocation(5, [8], 23.78, 90.4, at);
    expect(Object.keys(rider[0].payload).sort()).toEqual(['at', 'driverId', 'lat', 'lng', 'rideId']);
  });
});

describe('RealtimeService.offerToDriver', () => {
  it('goes to the driver room in the driver namespace', () => {
    const { service, driver, rider } = setup();
    service.offerToDriver(5, { rideId: 8, fareTk: 120 });
    expect(driver).toEqual([{ room: 'driver:5', event: 'ride:offer', payload: { rideId: 8, fareTk: 120 } }]);
    expect(rider).toEqual([]);
  });
});

describe('RealtimeService.offerWithdrawn', () => {
  it('goes to the driver room as ride:offer:withdrawn', () => {
    const { service, driver, rider } = setup();
    service.offerWithdrawn(5, { offerId: 7, rideId: 8, reason: 'TAKEN' });
    expect(driver).toEqual([
      { room: 'driver:5', event: 'ride:offer:withdrawn', payload: { offerId: 7, rideId: 8, reason: 'TAKEN' } },
    ]);
    expect(rider).toEqual([]);
  });
});

describe('RealtimeService without sockets', () => {
  it('does nothing before a gateway registered, and survives a namespace that throws', () => {
    const service = new RealtimeService({ query: vi.fn() } as unknown as DataSource);
    expect(() => service.rideUpdated(1, 'ACCEPTED', 2)).not.toThrow();
    service.register('rider', {
      to: () => {
        throw new Error('socket closed');
      },
    });
    expect(() => service.rideUpdated(1, 'ACCEPTED', 2)).not.toThrow();
    expect(() => service.driverLocation(1, [1], 1, 1)).not.toThrow();
  });
});

describe('RealtimeService: sockets that no longer belong to a ride room', () => {
  /** A namespace whose ride:8 room holds these sockets (userId each). */
  function roomOf(userIds: number[]) {
    const members = userIds.map((id) => ({
      data: { user: { id } },
      leave: vi.fn().mockResolvedValue(undefined),
      emit: vi.fn(),
    }));
    const namespace: Emitter = {
      to: () => ({ emit: () => undefined }),
      in: (room: string) => ({ fetchSockets: async () => (room === 'ride:8' ? members : []) }),
    };
    return { namespace, members };
  }
  const ride = (row: Record<string, unknown> | null) =>
    vi.fn((sql: string) => (sql.includes('AS riders') ? (row ? [row] : []) : [{ status: 'IN_PROGRESS', version: 5 }]));

  const setupRooms = (riders: number[], drivers: number[], row: Record<string, unknown> | null) => {
    const service = new RealtimeService({ query: ride(row) } as unknown as DataSource);
    const rider = roomOf(riders);
    const driver = roomOf(drivers);
    service.register('rider', rider.namespace);
    service.register('driver', driver.namespace);
    return { service, rider: rider.members, driver: driver.members };
  };

  it('removes a rider whose seat was cancelled, dropped off or marked no-show, and tells them with ride:left', async () => {
    const { service, rider } = setupRooms([3, 4], [5], { status: 'IN_PROGRESS', driverId: 5, riders: [4] });
    await service.rideChanged(8);
    expect(rider[0].leave).toHaveBeenCalledWith('ride:8');
    expect(rider[0].emit).toHaveBeenCalledWith('ride:left', { rideId: 8 });
    expect(rider[1].leave).not.toHaveBeenCalled();
  });

  it('removes a replaced driver and keeps the new one', async () => {
    const { service, driver } = setupRooms([], [5, 9], { status: 'ACCEPTED', driverId: 9, riders: [3] });
    await service.rideChanged(8);
    expect(driver[0].leave).toHaveBeenCalledWith('ride:8');
    expect(driver[0].emit).toHaveBeenCalledWith('ride:left', { rideId: 8 });
    expect(driver[1].leave).not.toHaveBeenCalled();
  });

  it('empties the room when the ride is over (after the final ride:updated went out)', async () => {
    const { service, rider, driver } = setupRooms([3], [5], { status: 'COMPLETED', driverId: 5, riders: [3] });
    await service.rideChanged(8);
    expect(rider[0].leave).toHaveBeenCalledWith('ride:8');
    expect(driver[0].leave).toHaveBeenCalledWith('ride:8');
  });

  it('rideUpdated checks the room as well', async () => {
    const { service, rider } = setupRooms([3], [], { status: 'IN_PROGRESS', driverId: 5, riders: [] });
    service.rideUpdated(8, 'IN_PROGRESS', 6);
    await vi.waitFor(() => expect(rider[0].leave).toHaveBeenCalledWith('ride:8'));
  });

  it('asks the database nothing when nobody sits in the room', async () => {
    const query = ride({ status: 'IN_PROGRESS', driverId: 5, riders: [] });
    const service = new RealtimeService({ query } as unknown as DataSource);
    service.register('rider', roomOf([]).namespace);
    service.register('driver', roomOf([]).namespace);
    await service.pruneRideRoom(8);
    expect(query).not.toHaveBeenCalled();
  });

  it('keeps everyone when the database cannot answer, and never throws', async () => {
    const service = new RealtimeService({ query: vi.fn().mockRejectedValue(new Error('db down')) } as unknown as DataSource);
    const rider = roomOf([3]);
    service.register('rider', rider.namespace);
    await expect(service.pruneRideRoom(8)).resolves.toBeUndefined();
    expect(rider.members[0].leave).not.toHaveBeenCalled();
  });

  it('removes everyone when the ride no longer exists', async () => {
    const { service, rider } = setupRooms([3], [], null);
    await service.pruneRideRoom(8);
    expect(rider[0].leave).toHaveBeenCalledWith('ride:8');
  });

  it('one socket that fails to leave does not stop the others', async () => {
    const { service, rider } = setupRooms([3, 4], [], { status: 'IN_PROGRESS', driverId: 5, riders: [] });
    rider[0].leave.mockRejectedValue(new Error('gone'));
    await service.pruneRideRoom(8);
    expect(rider[1].leave).toHaveBeenCalledWith('ride:8');
  });
});
