import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { activeRideOf, rideNews } from '@/lib/rides';
import { createTurns } from '@/lib/turns';
import type { DriverProfile, DriverStatus, Point, Ride } from '@/lib/types';
import { useInterval } from './useInterval';

/**
 * The driver's profile and running ride, read again every everyMs. onNews tells what others
 * changed on the ride, e.g. the rider cancelled.
 */
export function useDriverState(
  driverId: number,
  everyMs: number,
  onNews: (text: string) => void,
) {
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [ride, setRide] = useState<Ride | null>(null);
  const [error, setError] = useState<string | null>(null);
  const profileTurns = useRef(createTurns());
  const rideTurns = useRef(createTurns());
  const lastRide = useRef<Ride | null>(null);

  const refresh = useCallback(async () => {
    const isNewestProfile = profileTurns.current.take();
    const isNewestRide = rideTurns.current.take();
    try {
      const [me, rides] = await Promise.all([api.me(), api.myRides()]);
      if (isNewestProfile()) {
        setProfile(me);
      }
      if (isNewestRide()) {
        const news =
          lastRide.current && rideNews(lastRide.current, rides.items);
        if (news) {
          onNews(news);
        }
        lastRide.current = activeRideOf(rides.items, driverId) ?? null;
        setRide(lastRide.current);
      }
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, [driverId, onNews]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useInterval(() => void refresh(), everyMs);

  // Both answer with the profile: the location too, as the API sets a silent driver offline.
  const setStatus = useCallback(async (status: DriverStatus) => {
    const isNewest = profileTurns.current.take();
    const me = await api.setStatus(status);
    if (isNewest()) {
      setProfile(me);
    }
  }, []);
  const sendLocation = useCallback(
    async (point: Point & { accuracyM?: number }) => {
      const isNewest = profileTurns.current.take();
      const me = await api.sendLocation(point);
      if (isNewest()) {
        setProfile(me);
      }
      return me;
    },
    [],
  );

  return { profile, ride, error, refresh, setStatus, sendLocation };
}
