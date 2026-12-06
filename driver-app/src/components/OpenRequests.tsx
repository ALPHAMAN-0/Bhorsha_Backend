'use client';

import { useCallback, useEffect, useState } from 'react';
import { useInterval } from '@/hooks/useInterval';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { formatTk } from '@/lib/rides';
import type { OpenRide } from '@/lib/types';

/** How often the list of nearby requests is refreshed. */
const REFRESH_MS = 5_000;

/** Ride requests near the driver (GET /rides/open), with Accept. */
export function OpenRequests({ onAccepted }: { onAccepted: () => void }) {
  const [rides, setRides] = useState<OpenRide[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      setRides(await api.openRides());
      setError(null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useInterval(() => void refresh(), REFRESH_MS);

  async function accept(rideId: number) {
    setAccepting(rideId);
    setError(null);
    try {
      await api.accept(rideId);
      onAccepted();
    } catch (err) {
      setError(messageOf(err));
      void refresh();
    } finally {
      setAccepting(null);
    }
  }

  return (
    <section className="card">
      <div className="row">
        <h2>Ride requests near you</h2>
        <button
          type="button"
          className="secondary"
          onClick={() => void refresh()}
        >
          Refresh
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {rides.length === 0 ? (
        <p className="muted">
          No requests right now. This list updates every 5 seconds.
        </p>
      ) : (
        <ul className="list">
          {rides.map((ride) => (
            <li key={ride.rideId}>
              <div className="row">
                <strong>
                  {ride.vehicleType}
                  {ride.isShared && ' · shared'}
                </strong>
                <span>{formatTk(ride.fareTk)}</span>
              </div>
              <span className="muted">
                Pickup {ride.distanceKm} km away ·{' '}
                {ride.isShared ? `${ride.seatsFree} seat(s) free` : 'solo ride'}
              </span>
              <button
                type="button"
                disabled={accepting !== null}
                onClick={() => void accept(ride.rideId)}
              >
                {accepting === ride.rideId ? 'Accepting…' : 'Accept'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
