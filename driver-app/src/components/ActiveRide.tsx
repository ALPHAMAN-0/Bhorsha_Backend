'use client';

import Link from 'next/link';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useNow } from '@/hooks/useNow';
import { api } from '@/lib/client';
import { formatWait, serverClock } from '@/lib/clock';
import { dropOff, type FinishedSeat } from '@/lib/finished';
import { areaInSentence, areaWords, distanceKm, kmWords } from '@/lib/places';
import {
  canAskToShare,
  canCancel,
  canReportBreakdown,
  formatTk,
  initials,
  isBrokenDown,
  isWaitingAtPickup,
  livePassengers,
  mapLink,
  nextPickup,
  nextStop,
  noShowSecondsLeft,
  passengerWords,
  riderName,
  riderStars,
  rideWords,
  seatWords,
  stopFirst,
  takesJoinRequests,
  vehicleWords,
} from '@/lib/rides';
import type { Passenger, Point, Ride } from '@/lib/types';
import { ChatPanel } from './ChatPanel';
import { useDriver } from './DriverProvider';
import {
  BreakdownForm,
  type ReportedBreakdown,
  type TakenOver,
} from './Handovers';
import { Icon } from './Icon';
import { ConfirmButton, ErrorText } from './ui';

interface Props {
  ride: Ride;
  /** Where the driver is. */
  point: Point | null;
  /** Set when this driver took the ride over from one whose vehicle broke down. */
  taken: TakenOver | null;
  onDropped: (seat: FinishedSeat) => void;
  onBrokenDown: (breakdown: ReportedBreakdown) => void;
}

/** Where on the card the driver tapped: a passenger's id, or one of the ride's own buttons. */
type Spot = number | 'arrive' | 'cancel';

/** The ride the driver is running: arrive, take the PIN, drop off. */
export function ActiveRide({
  ride,
  point,
  taken,
  onDropped,
  onBrokenDown,
}: Props) {
  const { refresh, say, clearNews } = useDriver();
  const { busy, error, run } = useAction();
  const [tapped, setTapped] = useState<Spot>('arrive');
  const pickup = nextPickup(ride);
  const stop = taken ? null : nextStop(ride);
  const awayKm = point && stop ? distanceKm(point, stop.point) : null;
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
    <section className="ride">
      <div>
        <h2>{rideWords(ride.status)}</h2>
        <p className="muted">
          {stop &&
            !stop.isHere &&
            awayKm !== null &&
            `${kmWords(awayKm)} to ${riderName(stop.passenger)}’s ${stop.kind === 'pickup' ? 'pickup' : 'drop-off'} in a straight line · `}
          Ride {ride.id} · {vehicleWords(ride.vehicle_type)}
          {ride.is_shared && ' · shared'}
        </p>
      </div>
      {taken && <WhereRidersWait taken={taken} />}

      <ul className="riders">
        {stopFirst(ride).map((passenger) => (
          <PassengerItem
            key={passenger.id}
            ride={ride}
            passenger={passenger}
            busy={busy}
            error={errorAt(passenger.id)}
            act={(action, done) => act(passenger.id, action, done)}
            onDropped={onDropped}
          >
            {passenger === pickup && (
              <>
                <button
                  type="button"
                  className="wide"
                  disabled={busy}
                  onClick={() => void act('arrive', () => api.arrive(ride.id))}
                >
                  I have arrived
                  <span className="sr-only"> for {riderName(passenger)}</span>
                </button>
                <ErrorText>{errorAt('arrive')}</ErrorText>
              </>
            )}
          </PassengerItem>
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
  children: ReactNode;
}

function PassengerItem({
  ride,
  passenger,
  busy,
  error,
  act,
  onDropped,
  children,
}: ItemProps) {
  const { chats } = useDriver();
  const [chatting, setChatting] = useState(false);
  const isLive = livePassengers(ride).includes(passenger);
  const unread = chats.unreadOf(passenger.rider_id);
  const name = riderName(passenger);
  const said = chats.messagesOf(passenger.rider_id).at(-1);
  const isHere = isWaitingAtPickup(passenger) && !isBrokenDown(ride);
  /** Where they wait matters until they are on board; later, only what is new. */
  const showsSaid =
    isLive &&
    !chatting &&
    said?.from === 'RIDER' &&
    (passenger.status === 'CONFIRMED' || unread > 0);

  return (
    <li>
      <div className="rider">
        <span className="avatar" aria-hidden="true">
          {initials(name)}
        </span>
        <div className="doc-text">
          <strong>{name}</strong>
          <span>
            {riderStars(passenger)}
            {passenger.fare_bdt !== undefined &&
              ` · ${formatTk(passenger.fare_bdt)}`}
            {` · ${seatWords(passenger.seats).replace(' ', '\u00a0')}`}
          </span>
          {(!isLive || livePassengers(ride).length > 1) && (
            <span className={isLive ? 'badge online' : 'badge'}>
              {passengerWords(passenger)}
            </span>
          )}
        </div>
        {isLive && (
          <button
            type="button"
            className="chat-button"
            aria-expanded={chatting}
            aria-label={
              unread > 0 ? `Message ${name}, ${unread} new` : `Message ${name}`
            }
            onClick={() => setChatting(!chatting)}
          >
            <Icon name="chat" />
            {unread > 0 && !chatting && (
              <span className="count" aria-hidden="true">
                {unread}
              </span>
            )}
          </button>
        )}
      </div>
      {isLive && chatting && <ChatPanel passenger={passenger} />}
      {showsSaid && (
        <p className="said">
          <strong>{said.text}</strong>
          <span>Message from {name}</span>
        </p>
      )}
      {isLive && !isHere && <Stops passenger={passenger} />}
      {children}

      {isHere && (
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
          <Stops passenger={passenger} />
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
    <ul className="ask-stops">
      <li>
        <strong>{origin ?? areaWords(pickup) ?? 'Pickup'}</strong>
        <span>
          Pickup ·{' '}
          <a href={mapLink(pickup)} target="_blank" rel="noreferrer">
            Map<span className="sr-only"> of the pickup</span>
          </a>
        </span>
      </li>
      <li>
        <strong>{destination ?? areaWords(drop) ?? 'Drop-off'}</strong>
        <span>
          Drop-off ·{' '}
          <a href={mapLink(drop)} target="_blank" rel="noreferrer">
            Map<span className="sr-only"> of the drop-off</span>
          </a>
        </span>
      </li>
    </ul>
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
