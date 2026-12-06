'use client';

import { useState } from 'react';
import { useInterval } from '@/hooks/useInterval';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import {
  canCancel,
  formatTk,
  formatWait,
  hasWaitingPassenger,
  isWaitingAtPickup,
  mapLink,
  noShowSecondsLeft,
  riderLabel,
} from '@/lib/rides';
import type { Passenger, Ride } from '@/lib/types';

interface Props {
  ride: Ride;
  /** Reload the ride after an action; message is shown to the driver. */
  onChanged: (message?: string) => void;
}

/** The ride the driver is running: arrive, take the PIN, drop off, no-show. */
export function ActiveRide({ ride, onChanged }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged(done);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  function cancelRide() {
    if (window.confirm('Cancel this ride for every rider on it?')) {
      void run(() => api.cancel(ride.id), 'Ride cancelled.');
    }
  }

  const nextPickup = ride.passengers.find(
    (p) => p.status === 'CONFIRMED' && !p.arrived_at,
  );

  return (
    <section className="card">
      <div className="row">
        <h2>
          Ride #{ride.id} · {ride.vehicle_type}
          {ride.is_shared && ' · shared'}
        </h2>
        <span className="badge online">{ride.status}</span>
      </div>
      {error && <p className="error">{error}</p>}

      {hasWaitingPassenger(ride) && nextPickup && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => api.arrive(ride.id))}
        >
          {nextPickup.rider_first_name
            ? `I've arrived to pick up ${nextPickup.rider_first_name}`
            : "I've arrived at the pickup"}
        </button>
      )}

      <ul className="list">
        {ride.passengers.map((passenger) => (
          <PassengerItem
            key={passenger.id}
            rideId={ride.id}
            passenger={passenger}
            busy={busy}
            run={run}
          />
        ))}
      </ul>

      {canCancel(ride) && (
        <button
          type="button"
          className="danger"
          disabled={busy}
          onClick={cancelRide}
        >
          Cancel ride
        </button>
      )}
    </section>
  );
}

interface ItemProps {
  rideId: number;
  passenger: Passenger;
  busy: boolean;
  run: (action: () => Promise<unknown>, done?: string) => Promise<void>;
}

function PassengerItem({ rideId, passenger, busy, run }: ItemProps) {
  const [pin, setPin] = useState('');
  const id = passenger.id;

  return (
    <li>
      <div className="row">
        <strong>{riderLabel(passenger)}</strong>
        <span className="badge">{passenger.status}</span>
      </div>
      <span className="muted">
        {passenger.origin ?? 'Pickup'} → {passenger.destination ?? 'Drop-off'}
        {passenger.fare_bdt !== undefined &&
          ` · ${formatTk(passenger.fare_bdt)}`}
        {` · ${passenger.seats} seat(s)`}
      </span>
      <MapLinks passenger={passenger} />

      {isWaitingAtPickup(passenger) && (
        <>
          <form
            className="pin"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                () => api.pickup(rideId, id, pin.trim()),
                'Rider picked up.',
              );
            }}
          >
            <input
              aria-label="Pickup PIN"
              placeholder="PIN"
              inputMode="numeric"
              maxLength={4}
              pattern="\d{4}"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              required
            />
            <button type="submit" disabled={busy}>
              Pick up
            </button>
          </form>
          <NoShowButton
            arrivedAt={passenger.arrived_at as string}
            disabled={busy}
            onNoShow={() =>
              void run(() => api.noShow(rideId, id), 'Marked as a no-show.')
            }
          />
        </>
      )}

      {passenger.status === 'PICKED_UP' && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(
              () => api.dropoff(rideId, id),
              'Dropped off. The rider gets a receipt by email.',
            )
          }
        >
          Drop off
        </button>
      )}
    </li>
  );
}

function MapLinks({ passenger }: { passenger: Passenger }) {
  if (!passenger.pickup || !passenger.drop) {
    return null;
  }
  return (
    <span className="muted">
      <a href={mapLink(passenger.pickup)} target="_blank" rel="noreferrer">
        Pickup map
      </a>
      {' · '}
      <a href={mapLink(passenger.drop)} target="_blank" rel="noreferrer">
        Drop-off map
      </a>
    </span>
  );
}

/** The API allows a no-show 5 minutes after "I've arrived" (R5). */
function NoShowButton({
  arrivedAt,
  disabled,
  onNoShow,
}: {
  arrivedAt: string;
  disabled: boolean;
  onNoShow: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const left = noShowSecondsLeft(arrivedAt, now);
  useInterval(() => setNow(Date.now()), left > 0 ? 1_000 : null);

  return (
    <button
      type="button"
      className="secondary"
      disabled={disabled || left > 0}
      onClick={onNoShow}
    >
      {left > 0
        ? `No-show in ${formatWait(left)}`
        : 'Rider did not come (no-show)'}
    </button>
  );
}
