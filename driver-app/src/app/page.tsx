'use client';

import { useCallback, useEffect, useState } from 'react';
import { ActiveRide } from '@/components/ActiveRide';
import { OpenRequests } from '@/components/OpenRequests';
import { StatusCard } from '@/components/StatusCard';
import { useHeartbeat } from '@/hooks/useHeartbeat';
import { useInterval } from '@/hooks/useInterval';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { activeRideOf } from '@/lib/rides';
import { clearSession, loadSession, type Session } from '@/lib/session';
import type { DriverProfile, Point, Ride } from '@/lib/types';

/** How often the driver's status and running ride are reloaded. */
const REFRESH_MS = 5_000;

export default function DriverHome() {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [ride, setRide] = useState<Ride | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demoPoint, setDemoPoint] = useState<Point | null>(null);

  const online = profile?.status === 'ONLINE';
  const heartbeat = useHeartbeat(api, online, demoPoint);

  const refresh = useCallback(async (driverId: number) => {
    try {
      const [me, rides] = await Promise.all([api.me(), api.myRides()]);
      setProfile(me);
      setRide(activeRideOf(rides.items, driverId) ?? null);
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    const saved = loadSession();
    if (!saved) {
      window.location.replace('/login/');
      return;
    }
    setSession(saved);
    void refresh(saved.userId);
  }, [refresh]);

  useInterval(
    () => {
      if (session) {
        void refresh(session.userId);
      }
    },
    session ? REFRESH_MS : null,
  );

  async function toggleOnline() {
    if (!profile || !session) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setProfile(await api.setStatus(online ? 'OFFLINE' : 'ONLINE'));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  function changed(done?: string) {
    setMessage(done ?? null);
    if (session) {
      void refresh(session.userId);
    }
  }

  function logout() {
    clearSession();
    window.location.replace('/login/');
  }

  if (!session || !profile) {
    return <p className="muted">{error ?? 'Loading…'}</p>;
  }

  return (
    <>
      <header className="topbar">
        <h1>Hi, {session.name.split(' ')[0]}</h1>
        <button type="button" className="secondary" onClick={logout}>
          Log out
        </button>
      </header>
      {error && <p className="error">{error}</p>}
      {message && <p className="notice">{message}</p>}

      <StatusCard
        profile={profile}
        heartbeat={heartbeat}
        busy={busy}
        demoPoint={demoPoint}
        onToggle={() => void toggleOnline()}
        onDemoPoint={setDemoPoint}
      />

      {ride ? (
        <ActiveRide ride={ride} onChanged={changed} />
      ) : (
        online &&
        heartbeat.point &&
        heartbeat.lastSentAt && (
          <OpenRequests onAccepted={() => changed('Ride accepted.')} />
        )
      )}
    </>
  );
}
