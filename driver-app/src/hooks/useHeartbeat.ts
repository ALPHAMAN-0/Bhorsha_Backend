import { useCallback, useEffect, useRef, useState } from 'react';
import { type Api, messageOf } from '../lib/api';
import type { Point } from '../lib/types';
import { useInterval } from './useInterval';

/** The driver app sends its location every 10 s while online (README §10). */
export const LOCATION_EVERY_MS = 10_000;

export interface Heartbeat {
  point: Point | null;
  gpsError: string | null;
  sendError: string | null;
  lastSentAt: Date | null;
}

/**
 * While the driver is online, follows the phone's GPS (or a typed demo
 * location) and sends it to the API at once and then every 10 s. The API
 * sets a driver offline when these stop (R7, FR-DR-3).
 */
export function useHeartbeat(
  api: Api,
  online: boolean,
  demoPoint: Point | null,
): Heartbeat {
  const [gpsPoint, setGpsPoint] = useState<Point | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [lastSentAt, setLastSentAt] = useState<Date | null>(null);
  const point = demoPoint ?? gpsPoint;
  const latest = useRef<Point | null>(point);

  useEffect(() => {
    latest.current = point;
  }, [point]);

  useEffect(() => {
    if (!online || demoPoint) {
      return;
    }
    if (!('geolocation' in navigator)) {
      setGpsError('This browser has no location. Type a demo location.');
      return;
    }
    const watch = navigator.geolocation.watchPosition(
      (position) => {
        setGpsPoint({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        });
        setGpsError(null);
      },
      (error) => setGpsError(error.message || 'Location is blocked'),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 },
    );
    return () => navigator.geolocation.clearWatch(watch);
  }, [online, demoPoint]);

  const send = useCallback(async () => {
    const current = latest.current;
    if (!current) {
      return;
    }
    try {
      await api.sendLocation(current);
      setLastSentAt(new Date());
      setSendError(null);
    } catch (error) {
      setSendError(messageOf(error));
    }
  }, [api]);

  const hasPoint = point !== null;
  useEffect(() => {
    if (online && hasPoint) {
      void send();
    }
  }, [online, hasPoint, demoPoint, send]);
  useInterval(() => void send(), online ? LOCATION_EVERY_MS : null);

  // A typed demo location replaces the GPS, so its error no longer matters.
  return {
    point,
    gpsError: demoPoint ? null : gpsError,
    sendError,
    lastSentAt,
  };
}
