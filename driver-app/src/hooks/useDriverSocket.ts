import { useEffect, useRef } from 'react';
import { API_URL, refreshToken } from '@/lib/client';
import { loadSession } from '@/lib/session';
import {
  type DriverEvents,
  type DriverSocket,
  openDriverSocket,
} from '@/lib/socket';

/**
 * Keeps the /driver socket open while the app is, and follows the running ride. Without it the
 * app still works: it only asks the API more often.
 */
export function useDriverSocket(
  rideId: number | null,
  onStatus: (connected: boolean) => void,
  events: DriverEvents,
): void {
  const socket = useRef<DriverSocket | null>(null);
  const latest = useRef({ events, onStatus });

  useEffect(() => {
    latest.current = { events, onStatus };
  });

  useEffect(() => {
    const call =
      <Name extends keyof DriverEvents>(name: Name) =>
      (payload: Parameters<DriverEvents[Name]>[0]) =>
        (latest.current.events[name] as (p: typeof payload) => void)(payload);

    const opened = openDriverSocket({
      apiUrl: API_URL,
      getToken: () => loadSession()?.token ?? null,
      refresh: refreshToken,
      onStatus: (connected) => latest.current.onStatus(connected),
      events: {
        'ride:offer': call('ride:offer'),
        'ride:offer:withdrawn': call('ride:offer:withdrawn'),
        'ride:updated': call('ride:updated'),
        'ride:left': call('ride:left'),
        'join:updated': call('join:updated'),
        'ride:handover': call('ride:handover'),
        'chat:message': call('chat:message'),
      },
    });
    socket.current = opened;
    return () => {
      opened.close();
      socket.current = null;
    };
  }, []);

  useEffect(() => {
    socket.current?.follow(rideId);
  }, [rideId]);
}
