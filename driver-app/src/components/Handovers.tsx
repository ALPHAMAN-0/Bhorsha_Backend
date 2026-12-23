'use client';

import { type FormEvent, useEffect, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { useNow } from '@/hooks/useNow';
import { api } from '@/lib/client';
import { secondsUntil, serverClock } from '@/lib/clock';
import { seatsEndedSince } from '@/lib/finished';
import { areaWords, distanceWords } from '@/lib/places';
import { mapLink, vehicleWords } from '@/lib/rides';
import type { Handover, Point } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { CashToTake } from './FinishedSeats';
import { ErrorText, TimeLeft } from './ui';

/** Kept on the phone: the ride this driver could not finish. */
export interface ReportedBreakdown {
  rideId: number;
  /** How many drivers were told; null when it was reported on another phone. */
  told: number | null;
}

/** Kept on the phone: where the riders of a ride this driver took over are waiting. */
export interface TakenOver {
  rideId: number;
  point: Point;
  note: string | null;
}

/** "My vehicle broke down": another driver is asked to take the riders on. */
export function BreakdownForm({
  rideId,
  onReported,
}: {
  rideId: number;
  onReported: (breakdown: ReportedBreakdown) => void;
}) {
  const { heartbeat, refresh, clearNews } = useDriver();
  const { point } = heartbeat;
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();

  function report(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!point) {
      return;
    }
    void run(async () => {
      const handover = await api.reportBreakdown(
        rideId,
        point,
        note.trim() || undefined,
      );
      onReported({ rideId, told: handover.drivers_told ?? 0 });
      clearNews();
      await refresh();
    });
  }

  if (!open) {
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        My vehicle broke down
      </button>
    );
  }
  return (
    <form className="ask" onSubmit={report}>
      <p>
        We ask drivers near you to take your riders on. You are paid for the
        part you drove.
      </p>
      <label>
        What happened? (optional)
        <input
          autoFocus
          maxLength={200}
          placeholder="Flat tyre, near the petrol pump"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {!point && <p className="notice">Looking for your location…</p>}
      <ErrorText>{error}</ErrorText>
      <div className="buttons">
        <button
          type="button"
          className="secondary"
          onClick={() => setOpen(false)}
        >
          No, go back
        </button>
        <button type="submit" className="danger" disabled={busy || !point}>
          Ask drivers
        </button>
      </div>
    </form>
  );
}

/** After the report: the wait for another driver, and how it ended. */
export function HandoverWatch({
  rideId,
  told,
  onClose,
}: {
  rideId: number;
  told: number | null;
  onClose: () => void;
}) {
  const { refresh } = useDriver();
  const [over, setOver] = useState(false);
  const { data: handover, error } = useLoad(() => api.handover(rideId), {
    everyMs: over ? null : 5_000,
  });
  const status = handover?.handover_status;
  const failed = status === 'FAILED';
  const brokeDownAt = handover?.legs.at(-1)?.broke_down_at;

  useEffect(() => {
    if (status && status !== 'WAITING') {
      setOver(true);
      void refresh(); // the ride is no longer this driver's
    }
  }, [status, refresh]);

  if (!handover) {
    return error ? <ErrorText>{error}</ErrorText> : null;
  }
  if (status === 'WAITING') {
    return <Waiting handover={handover} told={told} />;
  }
  return (
    <section className="card">
      <div role="status">
        <h2>
          {failed ? 'No driver could come' : 'Another driver took your ride'}
        </h2>
        <p>
          {failed
            ? `Ride ${rideId} ended here. Riders pay only for the part they rode.`
            : 'Your riders go on with them. You are paid for the part you drove.'}
        </p>
      </div>
      {failed && brokeDownAt && (
        <CashAtBreakdown rideId={rideId} at={brokeDownAt} />
      )}
      <button type="button" onClick={onClose}>
        OK
      </button>
    </section>
  );
}

function Waiting({
  handover,
  told,
}: {
  handover: Handover;
  told: number | null;
}) {
  const now = useNow(serverClock.now);
  return (
    <section className="card strong">
      <div className="row">
        <h2>Waiting for another driver</h2>
        {handover.deadline && (
          <TimeLeft seconds={secondsUntil(handover.deadline, now)} />
        )}
      </div>
      <p>
        {told !== null && told > 0
          ? `We told ${told} ${told === 1 ? 'driver' : 'drivers'} near you. `
          : 'We show your ride to every driver who comes near. '}
        Stay with your riders. If nobody comes in time, the ride ends here.
      </p>
    </section>
  );
}

/** What to take from each rider who was on board. */
function CashAtBreakdown({ rideId, at }: { rideId: number; at: string }) {
  const { data: rides, error } = useLoad(() => api.myRides());
  const ride = rides?.items.find((r) => r.id === rideId);
  return (
    <>
      <ErrorText>{error}</ErrorText>
      {ride &&
        seatsEndedSince(ride, at).map((seat) => (
          <div key={seat.passengerId}>
            <h3>{seat.rider}</h3>
            <CashToTake seat={seat} />
          </div>
        ))}
    </>
  );
}

/** Rides near this driver whose vehicle broke down: the first to take one gets it. */
export function OpenHandovers({
  onTaken,
}: {
  onTaken: (ride: TakenOver) => void;
}) {
  const { handoverHints, refresh, say } = useDriver();
  const { data: open, reload } = useLoad(api.openHandovers, {
    everyMs: 10_000,
  });
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (handoverHints > 0) {
      void reload();
    }
  }, [handoverHints, reload]);

  function takeOver(rideId: number) {
    void run(async () => {
      const { legs } = await api.takeOver(rideId);
      const last = legs.filter((leg) => leg.breakdown).at(-1);
      if (last?.breakdown) {
        onTaken({ rideId, point: last.breakdown, note: last.note });
      }
      say('The ride is yours. Go to the riders.');
      await refresh();
    }).then((done) => (done ? undefined : reload()));
  }

  if (!open?.length) {
    return <ErrorText>{error}</ErrorText>;
  }
  return (
    <section className="card strong">
      <h2>Riders stuck near you</h2>
      <p className="muted">
        Their vehicle broke down. Take them on for the rest of the trip.
      </p>
      <ErrorText>{error}</ErrorText>
      <ul className="list">
        {open.map((handover) => (
          <li key={handover.ride_id}>
            <div className="row">
              <strong>{distanceWords(handover.distance_m)} away</strong>
              <span>{vehicleWords(handover.vehicle_type)}</span>
            </div>
            <span className="muted">
              {areaWords(handover.breakdown) ?? 'See the map'} ·{' '}
              <a
                href={mapLink(handover.breakdown)}
                target="_blank"
                rel="noreferrer"
              >
                Map
              </a>
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => takeOver(handover.ride_id)}
            >
              Take them on
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
