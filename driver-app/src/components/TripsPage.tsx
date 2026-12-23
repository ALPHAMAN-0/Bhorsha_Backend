'use client';

import { useState } from 'react';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { formatDateTime } from '@/lib/messages';
import {
  formatTk,
  passengerWords,
  riderName,
  rideWords,
  vehicleWords,
} from '@/lib/rides';
import type { Passenger, Ride } from '@/lib/types';
import { RateRider } from './RateRider';
import { ErrorText, SubPage } from './ui';

const PER_PAGE = 10;

export function TripsPage() {
  const [page, setPage] = useState(1);
  const { data, error } = useLoad(() => api.myRides(page, PER_PAGE), {
    key: String(page),
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / PER_PAGE)) : 1;

  return (
    <SubPage title="Past rides">
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="muted">Loading…</p>}
      {data?.total === 0 && <p>You have no rides yet.</p>}
      {data?.items.map((ride) => (
        <RideCard key={ride.id} ride={ride} />
      ))}
      {data && pages > 1 && (
        <nav className="buttons" aria-label="More rides">
          <button
            type="button"
            className="secondary"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Newer
          </button>
          <button
            type="button"
            className="secondary"
            disabled={page === pages}
            onClick={() => setPage(page + 1)}
          >
            Older
          </button>
        </nav>
      )}
    </SubPage>
  );
}

function RideCard({ ride }: { ride: Ride }) {
  const when = ride.completed_at ?? ride.cancelled_at ?? ride.created_at;
  return (
    <section className="card">
      <div className="row">
        <h2>{rideWords(ride.status)}</h2>
        <span className="muted">{when && formatDateTime(when)}</span>
      </div>
      <p className="muted">
        Ride {ride.id} · {vehicleWords(ride.vehicle_type)}
        {ride.is_shared && ' · shared'}
      </p>
      <ul className="list">
        {ride.passengers.map((passenger) => (
          <PastPassenger
            key={passenger.id}
            rideId={ride.id}
            passenger={passenger}
          />
        ))}
      </ul>
    </section>
  );
}

function PastPassenger({
  rideId,
  passenger,
}: {
  rideId: number;
  passenger: Passenger;
}) {
  const [stars, setStars] = useState<number | null>(null);
  const name = riderName(passenger);
  return (
    <li>
      <div className="row">
        <strong>{name}</strong>
        <span>
          {passenger.status === 'DROPPED'
            ? passenger.fare_bdt !== undefined && formatTk(passenger.fare_bdt)
            : passengerWords(passenger)}
        </span>
      </div>
      {passenger.status === 'DROPPED' &&
        (stars === null ? (
          <details>
            <summary>Rate {name}</summary>
            <RateRider
              rideId={rideId}
              riderId={passenger.rider_id}
              rider={name}
              onRated={setStars}
            />
          </details>
        ) : (
          <p role="status">
            You gave {name} {'★'.repeat(stars)}
          </p>
        ))}
    </li>
  );
}
