'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { useNow } from '@/hooks/useNow';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { secondsUntil, serverClock } from '@/lib/clock';
import { minutesWords, rideKind } from '@/lib/offers';
import { areaInSentence, areaWords, kmWords } from '@/lib/places';
import {
  formatTk,
  initials,
  riderName,
  riderStars,
  seatWords,
  vehicleWords,
} from '@/lib/rides';
import { matchWords, requestsToAnswer } from '@/lib/sharing';
import type { JoinRequest, Offer } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { TimeRing } from './ui';

/**
 * What needs an answer within seconds, at the bottom of every page: a ride offered by dispatch,
 * or a rider asking to join. The one that ends first is shown; the next follows.
 */
export function AskSheet() {
  const { session, offers, joins } = useDriver();
  const { held } = offers;
  const [joining] = requestsToAnswer(
    joins.requests,
    session.userId,
    serverClock.now(),
  );
  const now = useNow(Date.now, held !== null || joining !== undefined);

  const offerLeft = held ? secondsUntil(held.endsAt, now) : Infinity;
  const joinLeft = joining
    ? secondsUntil(joining.expires_at, serverClock.now())
    : Infinity;

  if (held && offerLeft <= joinLeft) {
    return (
      <OfferCard
        key={`offer-${held.offer.offerId}`}
        offer={held.offer}
        secondsLeft={offerLeft}
      />
    );
  }
  return joining ? (
    <JoinCard
      key={`join-${joining.id}`}
      request={joining}
      secondsLeft={joinLeft}
    />
  ) : null;
}

function OfferCard({
  offer,
  secondsLeft,
}: {
  offer: Offer;
  secondsLeft: number;
}) {
  const { offers } = useDriver();
  const area = areaInSentence(offer.destinationArea);
  const pickup = `Pickup ${minutesWords(offer.pickupEtaSeconds)} away`;

  const trip = [
    'Drop-off',
    kmWords(offer.tripDistanceKm),
    offer.predictedMinutes !== null && `about ${offer.predictedMinutes} min`,
  ].filter(Boolean);

  return (
    <AskCard
      title={`${vehicleWords(offer.vehicleType)} · ${rideKind(offer)}`}
      amount={formatTk(offer.fareTk)}
      note={
        offer.priority
          ? 'Another driver cancelled, so this rider is served first.'
          : null
      }
      spoken={`New ride, ${formatTk(offer.fareTk)}. ${pickup}${area ? `, to ${area}` : ''}.`}
      secondsLeft={secondsLeft}
      accept="Accept ride"
      accepted="Ride accepted."
      onAccept={() => api.accept(offer.rideId)}
      onDecline={() => api.declineOffer(offer.offerId)}
      onAnswered={() => offers.close(offer.offerId)}
      onFailed={offers.poll}
    >
      <Stops
        from={pickup}
        fromNote={`${kmWords(offer.pickupDistanceKm)} from you`}
        to={areaWords(offer.destinationArea) ?? 'Outside the areas we know'}
        toNote={trip.join(' · ')}
      />
      <p className="muted">You see the addresses once you accept.</p>
    </AskCard>
  );
}

/** Where the trip starts and ends. */
function Stops({
  from,
  fromNote,
  to,
  toNote,
}: {
  from: string;
  fromNote: string;
  to: string;
  toNote: string;
}) {
  return (
    <ul className="ask-stops">
      <li>
        <strong>{from}</strong>
        <span>{fromNote}</span>
      </li>
      <li>
        <strong>{to}</strong>
        <span>{toNote}</span>
      </li>
    </ul>
  );
}

function JoinCard({
  request,
  secondsLeft,
}: {
  request: JoinRequest;
  secondsLeft: number;
}) {
  const { joins } = useDriver();
  const name = riderName(request);
  const fare = formatTk(request.quoted_fare_bdt);

  return (
    <AskCard
      title={`${name} wants to join`}
      amount={`+${fare}`}
      note={request.match ? matchWords(request.match) : null}
      spoken={`${name} wants to join, ${fare}. ${request.match ? matchWords(request.match) : ''}`}
      secondsLeft={secondsLeft}
      accept={`Take ${name} along`}
      accepted={`${name} can join.`}
      onAccept={() => api.acceptJoin(request.id)}
      onDecline={() => api.declineJoin(request.id)}
      onAnswered={() => joins.close(request.id)}
      onFailed={joins.poll}
    >
      <Stops
        from={areaWords(request.pickup) ?? 'Outside the areas we know'}
        fromNote="Pickup"
        to={areaWords(request.drop) ?? 'Outside the areas we know'}
        toNote={`Drop-off · ${kmWords(request.distance_km)}`}
      />
      <div className="asker">
        <span className="avatar" aria-hidden="true">
          {initials(name)}
        </span>
        <div className="doc-text">
          <strong>{name}</strong>
          <span>
            {riderStars(request)} · {seatWords(request.seats)}
          </span>
        </div>
      </div>
    </AskCard>
  );
}

interface AskCardProps {
  title: string;
  /** The fare. */
  amount: string;
  note: string | null;
  /** Read out once when the card comes up. */
  spoken: string;
  secondsLeft: number;
  children: ReactNode;
  /** On the button. */
  accept: string;
  /** Said after it. */
  accepted: string;
  onAccept: () => Promise<unknown>;
  onDecline: () => Promise<unknown>;
  onAnswered: () => void;
  /** Asks the API what is still open: the card goes if this is not. */
  onFailed: () => Promise<void>;
}

function AskCard({
  title,
  amount,
  note,
  spoken,
  secondsLeft,
  children,
  accept,
  accepted,
  onAccept,
  onDecline,
  onAnswered,
  onFailed,
}: AskCardProps) {
  const router = useRouter();
  const [total] = useState(secondsLeft);
  const { refresh, say } = useDriver();
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);

  useEffect(() => {
    navigator.vibrate?.([200, 100, 200]);
  }, []);

  async function answer(kind: 'accept' | 'decline') {
    setBusy(kind);
    try {
      await (kind === 'accept' ? onAccept() : onDecline());
      onAnswered();
      if (kind === 'accept') {
        say(accepted);
        router.push('/'); // the ride is on the Drive page
      }
    } catch (error) {
      say(messageOf(error), 'alert');
      await onFailed();
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  return (
    <section className="sheet" aria-label={title}>
      <p className="sr-only" role="alert">
        {spoken}
      </p>
      <div className="ask-top">
        <div>
          <h2 className="badge brand">{title}</h2>
          <p className="fare">{amount}</p>
          {note && <p className="muted">{note}</p>}
        </div>
        <TimeRing seconds={secondsLeft} of={total} />
      </div>
      {children}
      <button
        type="button"
        className="wide"
        disabled={busy !== null}
        onClick={() => void answer('accept')}
      >
        {busy === 'accept' ? 'Accepting…' : accept}
      </button>
      <button
        type="button"
        className="decline"
        disabled={busy !== null}
        onClick={() => void answer('decline')}
      >
        {busy === 'decline' ? 'Declining…' : 'Decline'}
      </button>
    </section>
  );
}
