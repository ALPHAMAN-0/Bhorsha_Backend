import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DriverEvents, openDriverSocket } from './socket';
import { offer } from './testing';

type Listener = (...args: never[]) => void;

/** Stands in for a Socket.IO socket: the test plays the server. */
class FakeSocket {
  connected = false;
  active = true;
  sent: unknown[][] = [];
  connects = 0;
  private readonly listeners = new Map<string, Listener>();

  on(name: string, listener: Listener) {
    this.listeners.set(name, listener);
  }
  emit(...args: unknown[]) {
    this.sent.push(args);
  }
  connect() {
    this.connects += 1;
    this.active = true;
  }
  disconnect() {
    this.active = false;
  }
  fire(name: string, ...args: unknown[]) {
    if (name === 'connect') this.connected = true;
    if (name === 'disconnect') this.connected = false;
    (this.listeners.get(name) as ((...a: unknown[]) => void) | undefined)?.(
      ...args,
    );
  }
  /** The API refuses the handshake: Socket.IO then stops trying. */
  refuse(status: number) {
    this.active = false;
    this.fire(
      'connect_error',
      Object.assign(new Error('no'), { data: { status } }),
    );
  }
}

function setup() {
  const socket = new FakeSocket();
  const connect = vi.fn((_url: string, _options: { auth: unknown }) => socket);
  const refresh = vi.fn<(failed: string) => Promise<string | null>>(() =>
    Promise.resolve('new-jwt'),
  );
  const onStatus = vi.fn();
  const onOffer = vi.fn();
  const driver = openDriverSocket({
    apiUrl: 'https://api.test/api/v1',
    getToken: () => 'jwt',
    refresh,
    onStatus,
    events: { 'ride:offer': onOffer } as unknown as DriverEvents,
    connect: connect as never,
  });
  return { socket, connect, refresh, onStatus, onOffer, driver };
}

describe('openDriverSocket', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('connects to /driver beside the API, with the token of that moment', () => {
    const { connect } = setup();
    const [url, options] = connect.mock.calls[0];
    expect(url).toBe('https://api.test/driver');

    const send = vi.fn();
    (options.auth as (cb: typeof send) => void)(send);
    expect(send).toHaveBeenCalledWith({ token: 'jwt' });
  });

  it('passes events on', () => {
    const { socket, onOffer } = setup();
    socket.fire('ride:offer', offer());
    expect(onOffer).toHaveBeenCalledWith(offer());
  });

  it('follows the ride again after every reconnect', () => {
    const { socket, driver, onStatus } = setup();
    driver.follow(10); // before it is connected: joined on connect
    socket.fire('connect');
    socket.fire('disconnect');
    socket.fire('connect');

    expect(socket.sent).toEqual([
      ['ride:join', { rideId: 10 }],
      ['ride:join', { rideId: 10 }],
    ]);
    expect(onStatus.mock.calls.flat()).toEqual([true, false, true]);
  });

  it('leaves the old ride when it changes', () => {
    const { socket, driver } = setup();
    socket.fire('connect');
    driver.follow(10);
    driver.follow(10);
    driver.follow(null);
    expect(socket.sent).toEqual([
      ['ride:join', { rideId: 10 }],
      ['ride:leave', { rideId: 10 }],
    ]);
  });

  it('refreshes an expired token, then connects again', async () => {
    const { socket, refresh } = setup();
    socket.refuse(401);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(refresh).toHaveBeenCalledExactlyOnceWith('jwt');
    expect(socket.connects).toBe(1);
  });

  it('stops when the login is over, or is not a driver login', async () => {
    const { socket, refresh } = setup();
    refresh.mockResolvedValue(null);
    socket.refuse(401);
    socket.refuse(403);
    await vi.advanceTimersByTimeAsync(120_000);

    expect(refresh).toHaveBeenCalledOnce();
    expect(socket.connects).toBe(0);
  });

  it('waits longer each time the API keeps refusing', async () => {
    const { socket } = setup();
    for (const wait of [2_000, 4_000, 8_000]) {
      socket.refuse(401);
      await vi.advanceTimersByTimeAsync(wait - 1);
      const before = socket.connects;
      await vi.advanceTimersByTimeAsync(1);
      expect(socket.connects).toBe(before + 1);
    }
  });

  it('comes back after the API closed it, but not after the app did', async () => {
    const { socket, driver } = setup();
    socket.fire('connect');
    socket.active = false;
    socket.fire('disconnect');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(socket.connects).toBe(1);

    driver.close();
    socket.fire('disconnect');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(socket.connects).toBe(1);
  });
});
