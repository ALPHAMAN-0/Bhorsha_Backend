'use client';

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useNow } from '@/hooks/useNow';
import { api } from '@/lib/client';
import { formatWait, serverClock } from '@/lib/clock';
import { dropOff, type FinishedSeat } from '@/lib/finished';
import { areaInSentence, areaWords } from '@/lib/places';
import {
  canAskToShare,
  canCancel,
  canReportBreakdown,
  formatTk,
  isBrokenDown,
  isWaitingAtPickup,
  livePassengers,
  mapLink,
  nextPickup,
  noShowSecondsLeft,
  passengerWords,
  riderLabel,
  riderName,
  rideWords,
  seatWords,
  takesJoinRequests,
  vehicleWords,
} from '@/lib/rides';
import type { Passenger, Ride } from '@/lib/types';
import { ChatPanel } from './ChatPanel';
import { useDriver } from './DriverProvider';
import {
  BreakdownForm,
  type ReportedBreakdown,
  type TakenOver,
} from './Handovers';
import { ConfirmButton, ErrorText } from './ui';

interface Props {
  ride: Ride;
  /** Set when this driver took the ride over from one whose vehicle broke down. */
  taken: TakenOver | null;
  onDropped: (seat: FinishedSeat) => void;
  onBrokenDown: (breakdown: ReportedBreakdown) => void;
}

/** Where on the card the driver tapped: a passenger's id, or one of the ride's own buttons. */
type Spot = number | 'arrive' | 'cancel';

/** The ride the driver is running: arrive, take the PIN, drop off. */
export function ActiveRide({ ride, taken, onDropped, onBrokenDown }: Props) {
  const { refresh, say, clearNews } = useDriver();
  const { busy, error, run } = useAction();
  const [tapped, setTapped] = useState<Spot>('arrive');
  const pickup = nextPickup(ride);
  /** A refusal shows where the driver tapped: the top of the card may be scrolled out of sight. */
  const errorAt = (spot: Spot) => (spot === tapped ? error : null);

  /** Shows the ride as it is after the action, before the buttons work again. */
  async function act(
    spot: Spot,
    action: () => Promise<unknown>,
    done?: string,
  ) {
    clearNews();
    setTapped(spot);
    const ok = await run(async () => {
      await action();
      await refresh();
    });
    if (ok && done) {
      say(done);
    }
  }

  return (
    <section className="card">
      <div className="row">
        <h2>{rideWords(ride.status)}</h2>
        <span className="muted">
          Ride {ride.id} · {vehicleWords(ride.vehicle_type)}
          {ride.is_shared && ' · shared'}
        </span>
      </div>
      {taken && <WhereRidersWait taken={taken} />}

      {pickup && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void act('arrive', () => api.arrive(ride.id))}
        >
          I have arrived for {riderName(pickup)}
        </button>
      )}
      <ErrorText>{errorAt('arrive')}</ErrorText>

      <ul className="list">
        {ride.passengers.map((passenger) => (
          <PassengerItem
            key={passenger.id}
            ride={ride}
            passenger={passenger}
            busy={busy}
            error={errorAt(passenger.id)}
            act={(action, done) => act(passenger.id, action, done)}
            onDropped={onDropped}
          />
        ))}
      </ul>

      {(takesJoinRequests(ride) || canAskToShare(ride)) && (
        <Link className="button secondary" href="/share/">
          {ride.is_shared
            ? `Fill ${seatWords(ride.seats_free)}`
            : 'Ask to share this ride'}
        </Link>
      )}
      {canReportBreakdown(ride) && (
        <BreakdownForm rideId={ride.id} onReported={onBrokenDown} />
      )}
      {canCancel(ride) && (
        <ConfirmButton
          question={
            livePassengers(ride).length > 1
              ? 'Cancel this ride for every rider on it?'
              : 'Cancel this ride?'
          }
          yes="Yes, cancel"
          no="No, keep it"
          disabled={busy}
          onConfirm={() =>
            void act('cancel', () => api.cancel(ride.id), 'Ride cancelled.')
          }
        >
          Cancel ride
        </ConfirmButton>
      )}
      <ErrorText>{errorAt('cancel')}</ErrorText>
    </section>
  );
}

function WhereRidersWait({ taken }: { taken: TakenOver }) {
  const area = areaInSentence(taken.point);
  return (
    <p className="notice">
      The riders wait where their vehicle broke down
      {area && `, ${area}`}.{' '}
      <a href={mapLink(taken.point)} target="_blank" rel="noreferrer">
        Map
      </a>
      {taken.note && ` The driver says: “${taken.note}”`}
    </p>
  );
}

interface ItemProps {
  ride: Ride;
  passenger: Passenger;
  busy: boolean;
  /** Why the last tap on this passenger's buttons was refused. */
  error: string | null;
  act: (action: () => Promise<unknown>, done?: string) => Promise<void>;
  onDropped: (seat: FinishedSeat) => void;
}

function PassengerItem({
  ride,
  passenger,
  busy,
  error,
  act,
  onDropped,
}: ItemProps) {
  const { chats } = useDriver();
  const [chatting, setChatting] = useState(false);
  const isLive = livePassengers(ride).includes(passenger);
  const unread = chats.unreadOf(passenger.rider_id);
  const name = riderName(passenger);

  return (
    <li>
      <div className="row">
        <strong>{riderLabel(passenger)}</strong>
        <span className={isLive ? 'badge online' : 'badge'}>
          {passengerWords(passenger)}
        </span>
      </div>
      <Stops passenger={passenger} />
      <span className="muted">
        {passenger.fare_bdt !== undefined &&
          `${formatTk(passenger.fare_bdt)} · `}
        {seatWords(passenger.seats)}
      </span>

      {isWaitingAtPickup(passenger) && !isBrokenDown(ride) && (
        <>
          <PinForm
            name={name}
            busy={busy}
            onPin={(pin) =>
              void act(
                () => api.pickup(ride.id, passenger.id, pin),
                `${name} is on board.`,
              )
            }
          />
          <ErrorText>{error}</ErrorText>
          <NoShowButton
            name={name}
            arrivedAt={passenger.arrived_at as string}
            busy={busy}
            onNoShow={() =>
              void act(
                () => api.noShow(ride.id, passenger.id),
                `${name} is marked as not there.`,
              )
            }
          />
        </>
      )}

      {passenger.status === 'PICKED_UP' && !isBrokenDown(ride) && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void act(async () =>
                onDropped(await dropOff(api, ride.id, passenger)),
              )
            }
          >
            Drop off {name}
          </button>
          <ErrorText>{error}</ErrorText>
        </>
      )}

      {isLive && (
        <button
          type="button"
          className="secondary"
          aria-expanded={chatting}
          onClick={() => setChatting(!chatting)}
        >
          {chatting ? 'Close chat' : `Message ${name}`}
          {unread > 0 && !chatting && ` (${unread} new)`}
        </button>
      )}
      {isLive && chatting && <ChatPanel passenger={passenger} />}
    </li>
  );
}

/** From where to where, each with a map for the way there. */
function Stops({ passenger }: { passenger: Passenger }) {
  const { pickup, drop, origin, destination } = passenger;
  if (!pickup || !drop) {
    return null;
  }
  return (
    <dl className="stops">
      <dt>From</dt>
      <dd>
        {origin ?? areaWords(pickup) ?? 'Pickup'}{' '}
        <a href={mapLink(pickup)} target="_blank" rel="noreferrer">
          Map<span className="sr-only"> of the pickup</span>
        </a>
      </dd>
      <dt>To</dt>
      <dd>
        {destination ?? areaWords(drop) ?? 'Drop-off'}{' '}
        <a href={mapLink(drop)} target="_blank" rel="noreferrer">
          Map<span className="sr-only"> of the drop-off</span>
        </a>
      </dd>
    </dl>
  );
}

function PinForm({
  name,
  busy,
  onPin,
}: {
  name: string;
  busy: boolean;
  onPin: (pin: string) => void;
}) {
  const [pin, setPin] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onPin(pin.trim());
  }

  return (
    <form className="inline pin" onSubmit={submit}>
      <label>
        Ask {name} for the 4-digit PIN
        <input
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          pattern="\d{4}"
          title="4 digits"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          required
        />
      </label>
      <button type="submit" disabled={busy}>
        Pick up
      </button>
    </form>
  );
}

/** The API allows it 5 minutes after "I have arrived" (R5). */
function NoShowButton({
  name,
  arrivedAt,
  busy,
  onNoShow,
}: {
  name: string;
  arrivedAt: string;
  busy: boolean;
  onNoShow: () => void;
}) {
  const now = useNow(serverClock.now);
  const left = noShowSecondsLeft(arrivedAt, now);
  if (left > 0) {
    return (
      <p className="muted">
        If {name} does not come, you can leave in {formatWait(left)}.
      </p>
    );
  }
  return (
    <ConfirmButton
      question={`Leave without ${name}?`}
      yes="Yes, leave"
      no="No, wait"
      disabled={busy}
      onConfirm={onNoShow}
    >
      {name} did not come
    </ConfirmButton>
  );
}
