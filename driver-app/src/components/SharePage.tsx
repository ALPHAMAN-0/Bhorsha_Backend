'use client';

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { useNow } from '@/hooks/useNow';
import { ApiError, messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { secondsUntil, serverClock } from '@/lib/clock';
import { formatTime } from '@/lib/messages';
import { kmWords } from '@/lib/places';
import {
  canAskToShare,
  formatTk,
  isBrokenDown,
  livePassengers,
  riderName,
  seatWords,
  takesJoinRequests,
  vehicleWords,
} from '@/lib/rides';
import {
  invitable,
  invitesFor,
  inviteWords,
  isOfferOpen,
  type KeptRouteOffer,
  openOfferIdIn,
} from '@/lib/sharing';
import type { Place, Ride, SharePrompt, Vehicle } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { PlacePicker } from './PlacePicker';
import { ErrorText, TimeLeft } from './ui';

/** More riders in one car: on the running ride, or on the driver's own way somewhere. */
export function SharePage() {
  const { ride, routeOffer } = useDriver();
  const now = useNow(serverClock.now, routeOffer !== null);
  const mayOffer = !ride || takesJoinRequests(ride);
  return (
    <>
      <h1>Share</h1>
      {ride && canAskToShare(ride) && <AskToShare key={ride.id} ride={ride} />}
      {ride?.is_shared && !isBrokenDown(ride) && <FillSeats ride={ride} />}
      {isOfferOpen(routeOffer, now) ? (
        <OpenRouteOffer offer={routeOffer} />
      ) : (
        mayOffer && <NewRouteOffer />
      )}
      {ride && !ride.is_shared && !canAskToShare(ride) && (
        <p className="muted">This ride cannot be shared.</p>
      )}
    </>
  );
}

/* ------------------------------------------------- ask the solo rider (R9) */

/** The question asked on this ride, and when its answer is due by this phone's clock. */
async function askedOn(
  rideId: number,
): Promise<{ prompt: SharePrompt | null; endsAt: number }> {
  try {
    const prompt = await api.sharePrompt(rideId);
    return { prompt, endsAt: Date.now() + prompt.seconds_left * 1000 };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { prompt: null, endsAt: 0 }; // not asked yet
    }
    throw error;
  }
}

function AskToShare({ ride }: { ride: Ride }) {
  const { refresh } = useDriver();
  const [rider] = livePassengers(ride);
  const name = riderName(rider);
  const { busy, error, run } = useAction();
  const [waiting, setWaiting] = useState(false);
  const {
    data,
    error: loadError,
    reload,
  } = useLoad(
    async () => {
      const asked = await askedOn(ride.id);
      setWaiting(asked.prompt?.status === 'PENDING');
      if (asked.prompt?.status === 'ACCEPTED') {
        await refresh(); // the ride is shared: that is told as news, and this card goes
      }
      return asked;
    },
    { everyMs: waiting ? 2_000 : null },
  );
  const now = useNow(Date.now, waiting);

  function ask() {
    void run(async () => {
      await api.askToShare(ride.id);
      await reload();
    });
  }

  if (!data) {
    return <ErrorText>{loadError}</ErrorText>;
  }
  const { prompt, endsAt } = data;
  return (
    <section className="card">
      <h2>Ask {name} to share</h2>
      {prompt === null && (
        <>
          <p className="muted">
            If {name} says yes, they pay less and other riders can join. You can
            ask once.
          </p>
          <button type="button" disabled={busy} onClick={ask}>
            Ask {name}
          </button>
        </>
      )}
      {prompt?.status === 'PENDING' && (
        <div className="row">
          <p>Waiting for {name} to answer.</p>
          <TimeLeft seconds={secondsUntil(endsAt, now)} />
        </div>
      )}
      <p role="status">
        {prompt?.status === 'DECLINED' && `${name} said no. Nothing changes.`}
        {prompt?.status === 'EXPIRED' &&
          `${name} did not answer. Nothing changes.`}
      </p>
      <ErrorText>{error}</ErrorText>
    </section>
  );
}

/* ------------------------------------------------ riders for the free seats */

function FillSeats({ ride }: { ride: Ride }) {
  const { session, online, joins } = useDriver();
  const { data: open, error: loadError } = useLoad(
    async () => (online ? api.openRides() : []),
    { key: String(online), everyMs: 10_000 },
  );
  const { busy, error, run } = useAction();
  const now = useNow(serverClock.now);
  const waiting = invitable(open ?? [], ride);
  const invites = invitesFor(joins.requests, session.userId, ride.id);
  /** Which invite a waiting rider got: neither list says it. */
  const [sent, setSent] = useState<Record<number, number>>({});
  const isInvited = (waitingRideId: number) =>
    invites.some(
      (invite) =>
        invite.id === sent[waitingRideId] && invite.status === 'PENDING',
    );

  return (
    <section className="card">
      <h2>{seatWords(ride.seats_free)} free on your ride</h2>
      {ride.seats_free > 0 && (
        <p className="muted">
          {online
            ? 'When a rider is going your way, we ask you if they can join.'
            : 'Go online, so riders going your way can ask to join.'}
        </p>
      )}
      <ErrorText>{error ?? loadError}</ErrorText>
      {ride.seats_free > 0 && waiting.length > 0 && (
        <>
          <h3>Waiting near you</h3>
          <ul className="list">
            {waiting.map((rider) => (
              <li key={rider.rideId}>
                <div className="row">
                  <strong>{kmWords(rider.distanceKm)} away</strong>
                  <button
                    type="button"
                    disabled={busy || isInvited(rider.rideId)}
                    onClick={() =>
                      void run(async () => {
                        const invite = await api.invite(ride.id, rider.rideId);
                        setSent((all) => ({ ...all, [rider.rideId]: invite.id }));
                        await joins.poll();
                      })
                    }
                  >
                    {isInvited(rider.rideId) ? 'Invited' : 'Invite'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {invites.length > 0 && (
        <>
          <h3>Your invites</h3>
          <ul className="list">
            {invites.map((invite) => (
              <li key={invite.id}>
                <div className="row">
                  <span>
                    {inviteWords(invite)} · {formatTk(invite.quoted_fare_bdt)}
                  </span>
                  {invite.status === 'PENDING' && (
                    <TimeLeft seconds={secondsUntil(invite.expires_at, now)} />
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/* ----------------------------------------------- seats on the driver's way */

const HOW_LONG = [
  { minutes: 30, label: '30 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 120, label: '2 hours' },
  { minutes: 240, label: '4 hours' },
];

function NewRouteOffer() {
  const { online, heartbeat, setRouteOffer } = useDriver();
  const { data: vehicles, error: loadError } = useLoad(api.vehicles);
  const shareable = vehicles?.filter((vehicle) => vehicle.type !== 'BIKE');

  return (
    <section className="card">
      <h2>Offer seats on your way</h2>
      <p className="muted">
        Going somewhere? Riders on the same way can ask to join.
      </p>
      <ErrorText>{loadError}</ErrorText>
      {shareable?.length === 0 && (
        <p>
          You need a car or a CNG. <Link href="/vehicles/">Your vehicles</Link>
        </p>
      )}
      {!online && (
        <p>
          You are offline. <Link href="/">Go online first</Link>
        </p>
      )}
      {online && shareable && shareable.length > 0 && (
        <RouteOfferForm
          vehicles={shareable}
          from={heartbeat.point}
          onOpen={setRouteOffer}
        />
      )}
    </section>
  );
}

function RouteOfferForm({
  vehicles,
  from,
  onOpen,
}: {
  vehicles: Vehicle[];
  from: { lat: number; lng: number } | null;
  onOpen: (offer: KeptRouteOffer) => void;
}) {
  const [vehicleId, setVehicleId] = useState(vehicles[0].id);
  const [to, setTo] = useState<Place | null>(null);
  const [seats, setSeats] = useState(1);
  const [minutes, setMinutes] = useState(60);
  const { busy, error, run } = useAction();

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!from || !to) {
      return;
    }
    void run(async () => {
      try {
        const offer = await api.publishRoute({
          vehicleId,
          fromLat: from.lat,
          fromLng: from.lng,
          toLat: to.lat,
          toLng: to.lng,
          seatsOffered: seats,
          validForMinutes: minutes,
        });
        onOpen({
          id: offer.id,
          to: to.label,
          seats: offer.seatsOffered,
          expiresAt: offer.expiresAt,
        });
      } catch (err) {
        const id = openOfferIdIn(messageOf(err));
        if (id === null) {
          throw err;
        }
        onOpen({ id, to: null, seats: null, expiresAt: null });
      }
    });
  }

  return (
    <form className="stack" onSubmit={publish}>
      <PlacePicker label="Where are you going?" onChange={setTo} />
      {vehicles.length > 1 && (
        <label>
          Vehicle
          <select
            value={vehicleId}
            onChange={(e) => setVehicleId(Number(e.target.value))}
          >
            {vehicles.map((vehicle) => (
              <option key={vehicle.id} value={vehicle.id}>
                {vehicleWords(vehicle.type)} {vehicle.regNo}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="pair">
        <label>
          Free seats
          <select
            value={seats}
            onChange={(e) => setSeats(Number(e.target.value))}
          >
            {[1, 2, 3].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          For how long?
          <select
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            {HOW_LONG.map(({ minutes: value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!from && <p className="notice">Looking for your location…</p>}
      <ErrorText>{error}</ErrorText>
      <button type="submit" disabled={busy || !to || !from}>
        Offer {seatWords(seats)}
      </button>
    </form>
  );
}

function OpenRouteOffer({ offer }: { offer: KeptRouteOffer }) {
  const { setRouteOffer, say } = useDriver();
  const { busy, error, run } = useAction();

  function stop() {
    void run(async () => {
      try {
        await api.withdrawRoute(offer.id);
      } catch (err) {
        if (!(err instanceof ApiError && [404, 409].includes(err.status))) {
          throw err;
        }
        say(messageOf(err)); // it is gone already: nothing to take down
      }
      setRouteOffer(null);
    });
  }

  return (
    <section className="card strong">
      <h2>Your offer is open</h2>
      <p>
        {offer.to && offer.seats
          ? `${seatWords(offer.seats)} to ${offer.to}`
          : 'You offered seats before. Stop that offer to make a new one.'}
        {offer.expiresAt && `, until ${formatTime(offer.expiresAt)}`}
      </p>
      {offer.to && (
        <p className="muted">
          When a rider asks to join, you have a few seconds to answer. Keep the
          app open.
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={stop}
      >
        Stop offering
      </button>
    </section>
  );
}
