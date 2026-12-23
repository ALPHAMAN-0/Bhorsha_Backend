import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { activeRideOf, rideNews, statusNews } from '@/lib/rides';
import { createTurns } from '@/lib/turns';
import type { DriverProfile, DriverStatus, Point, Ride } from '@/lib/types';
import { useInterval } from './useInterval';

/**
 * The driver's profile and running ride, read again every everyMs. onNews tells what the driver
 * did not do: the rider cancelled, or the API set them offline.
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
  const lastStatus = useRef<DriverStatus>(undefined);
  const chosen = useRef<DriverStatus | null>(null);

  const showProfile = useCallback(
    (me: DriverProfile) => {
      const news = statusNews(lastStatus.current, me.status, chosen.current);
      if (news) {
        onNews(news);
      }
      lastStatus.current = me.status;
      setProfile(me);
    },
    [onNews],
  );

  const refresh = useCallback(async () => {
    const isNewestProfile = profileTurns.current.take();
    const isNewestRide = rideTurns.current.take();
    try {
      const [me, rides] = await Promise.all([api.me(), api.myRides()]);
      if (isNewestProfile()) {
        showProfile(me);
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
  }, [driverId, onNews, showProfile]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useInterval(() => void refresh(), everyMs);

  // Both answer with the profile: the location too, as the API sets a silent driver offline.
  const setStatus = useCallback(
    async (status: DriverStatus) => {
      const isNewest = profileTurns.current.take();
      chosen.current = status;
      try {
        const me = await api.setStatus(status);
        if (isNewest()) {
          showProfile(me);
        }
      } catch (err) {
        chosen.current = null; // refused: nothing was changed
        throw err;
      }
    },
    [showProfile],
  );
  const sendLocation = useCallback(
    async (point: Point & { accuracyM?: number }) => {
      const isNewest = profileTurns.current.take();
      const me = await api.sendLocation(point);
      if (isNewest()) {
        showProfile(me);
      }
      return me;
    },
    [showProfile],
  );

  return { profile, ride, error, refresh, setStatus, sendLocation };
}
