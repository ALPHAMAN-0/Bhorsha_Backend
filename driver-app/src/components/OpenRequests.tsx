'use client';

import { useAction } from '@/hooks/useAction';
import { api } from '@/lib/client';
import { kmWords } from '@/lib/places';
import { formatTk, seatWords, vehicleWords } from '@/lib/rides';
import { useDriver } from './DriverProvider';
import { ErrorText } from './ui';

/**
 * While the driver waits. With dispatch on, a ride comes up as an offer at the bottom of the
 * screen; with it off, the open rides nearby are listed here to choose from.
 */
export function OpenRequests() {
  const { offers, refresh, say } = useDriver();
  const { busy, error, run } = useAction();

  async function accept(rideId: number) {
    const done = await run(async () => {
      await api.accept(rideId);
      await refresh();
    });
    if (done) {
      say('Ride accepted.');
    } else {
      void offers.poll();
    }
  }

  return (
    <section className="card">
      <h2>Rides near you</h2>
      <ErrorText>{error ?? offers.error}</ErrorText>
      {offers.list.length === 0 ? (
        <p className="muted">
          No ride yet. When there is one, it comes up here with a few seconds to
          answer.
        </p>
      ) : (
        <ul className="list">
          {offers.list.map((ride) => (
            <li key={ride.rideId}>
              <div className="row">
                <strong>{formatTk(ride.fareTk)}</strong>
                <span>Pickup {kmWords(ride.distanceKm)} away</span>
              </div>
              <span className="muted">
                {vehicleWords(ride.vehicleType)} ·{' '}
                {ride.isShared
                  ? `shared, ${seatWords(ride.seatsFree)} left`
                  : 'one rider only'}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void accept(ride.rideId)}
              >
                Accept
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
