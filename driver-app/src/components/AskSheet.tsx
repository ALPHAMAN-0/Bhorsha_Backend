'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { useNow } from '@/hooks/useNow';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { secondsUntil, serverClock } from '@/lib/clock';
import { minutesWords } from '@/lib/offers';
import { areaInSentence, kmWords } from '@/lib/places';
import {
  formatTk,
  riderName,
  riderStars,
  seatWords,
  vehicleWords,
} from '@/lib/rides';
import { matchWords, requestsToAnswer } from '@/lib/sharing';
import type { JoinRequest, Offer } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { TimeLeft } from './ui';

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

  return (
    <AskCard
      title={offer.priority ? 'New ride · served first' : 'New ride'}
      spoken={`New ride, ${formatTk(offer.fareTk)}. ${pickup}${area ? `, to ${area}` : ''}.`}
      secondsLeft={secondsLeft}
      accepted="Ride accepted."
      onAccept={() => api.accept(offer.rideId)}
      onDecline={() => api.declineOffer(offer.offerId)}
      onAnswered={() => offers.close(offer.offerId)}
      onFailed={offers.poll}
    >
      <p className="big">{formatTk(offer.fareTk)}</p>
      <p>
        <strong>{pickup}</strong> · {kmWords(offer.pickupDistanceKm)}
      </p>
      <p>
        Trip {kmWords(offer.tripDistanceKm)}
        {offer.predictedMinutes !== null &&
          `, about ${offer.predictedMinutes} min`}
        {area && ` · to ${area}`}
      </p>
      <p className="muted">
        {vehicleWords(offer.vehicleType)} ·{' '}
        {offer.isShared
          ? `shared, ${seatWords(offer.seatsFree)} left`
          : 'one rider only'}
      </p>
    </AskCard>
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
  const from = areaInSentence(request.pickup);
  const to = areaInSentence(request.drop);

  return (
    <AskCard
      title={`${name} wants to join`}
      spoken={`${name} wants to join, ${fare}. ${request.match ? matchWords(request.match) : ''}`}
      secondsLeft={secondsLeft}
      accepted={`${name} can join.`}
      onAccept={() => api.acceptJoin(request.id)}
      onDecline={() => api.declineJoin(request.id)}
      onAnswered={() => joins.close(request.id)}
      onFailed={joins.poll}
    >
      <p className="big">+{fare}</p>
      {request.match && (
        <p>
          <strong>{matchWords(request.match)}</strong>
        </p>
      )}
      <p>
        {from && to && `From ${from} to ${to} · `}
        {kmWords(request.distance_km)}
      </p>
      <p className="muted">
        {riderStars(request)} · {seatWords(request.seats)}
      </p>
    </AskCard>
  );
}

interface AskCardProps {
  title: string;
  /** Read out once when the card comes up. */
  spoken: string;
  secondsLeft: number;
  children: ReactNode;
  accepted: string;
  onAccept: () => Promise<unknown>;
  onDecline: () => Promise<unknown>;
  onAnswered: () => void;
  /** Asks the API what is still open: the card goes if this is not. */
  onFailed: () => Promise<void>;
}

function AskCard({
  title,
  spoken,
  secondsLeft,
  children,
  accepted,
  onAccept,
  onDecline,
  onAnswered,
  onFailed,
}: AskCardProps) {
  const router = useRouter();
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
      <div className="row">
        <h2>{title}</h2>
        <TimeLeft seconds={secondsLeft} />
      </div>
      {children}
      <div className="buttons">
        <button
          type="button"
          className="secondary"
          disabled={busy !== null}
          onClick={() => void answer('decline')}
        >
          {busy === 'decline' ? 'Declining…' : 'Decline'}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void answer('accept')}
        >
          {busy === 'accept' ? 'Accepting…' : 'Accept'}
        </button>
      </div>
    </section>
  );
}
