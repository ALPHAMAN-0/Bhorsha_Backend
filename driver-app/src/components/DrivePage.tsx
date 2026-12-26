'use client';

import { useEffect } from 'react';
import { useKept } from '@/hooks/useKept';
import { type FinishedSeat, withSeat } from '@/lib/finished';
import {
  directionsLink,
  isBrokenDown,
  nextStop,
  riderName,
  type Stop,
} from '@/lib/rides';
import { areaWords } from '@/lib/places';
import type { Point } from '@/lib/types';
import { ActiveRide } from './ActiveRide';
import { useDriver } from './DriverProvider';
import { DriverMap } from './DriverMap';
import { FinishedSeats } from './FinishedSeats';
import {
  HandoverWatch,
  OpenHandovers,
  type ReportedBreakdown,
  type TakenOver,
} from './Handovers';
import { HeadingHomeCard } from './HeadingHomeCard';
import { Icon } from './Icon';
import { OpenRequests } from './OpenRequests';
import { DemoLocation, StatusCard } from './StatusCard';
import { TodayStats } from './TodayStats';

/** The driver's main page: the ride they are on, or the wait for the next one. */
export function DrivePage() {
  const {
    session,
    profile,
    ride,
    online,
    heartbeat,
    offers,
    error,
    wantLocation,
  } = useDriver();
  const driverId = session.userId;
  const [finished, changeFinished] = useKept<FinishedSeat[]>(
    'finished',
    driverId,
  );
  const [breakdown, changeBreakdown] = useKept<ReportedBreakdown>(
    'breakdown',
    driverId,
  );
  const [taken, changeTaken] = useKept<TakenOver>('takenOver', driverId);

  const keepSeat = (seat: FinishedSeat) =>
    changeFinished((seats) => withSeat(seats ?? [], seat, Date.now()));
  const isWaiting = online && !ride && heartbeat.lastSentAt !== null;

  // Reported on another phone: keep it here too, to tell how it ended once the ride is gone.
  const brokenRideId = ride && isBrokenDown(ride) ? ride.id : null;
  useEffect(() => {
    if (brokenRideId !== null) {
      changeBreakdown((kept) =>
        kept?.rideId === brokenRideId
          ? kept
          : { rideId: brokenRideId, told: null },
      );
    }
  }, [brokenRideId, changeBreakdown]);

  // The map shows the driver before they go online too; only then does the location go out.
  useEffect(() => wantLocation(), [wantLocation]);

  const page = (
    <>
      <h1 className="sr-only">Hi, {session.name.split(' ')[0]}</h1>
      {!profile && !error && <p className="muted">Loading…</p>}

      <FinishedSeats
        seats={finished ?? []}
        onChange={keepSeat}
        onDone={(done) =>
          changeFinished((seats) =>
            (seats ?? []).filter((s) => s.passengerId !== done.passengerId),
          )
        }
      />
      {breakdown && (
        <HandoverWatch
          key={breakdown.rideId}
          rideId={breakdown.rideId}
          told={breakdown.told}
          onClose={() => changeBreakdown(() => null)}
        />
      )}
      {ride && (
        <ActiveRide
          ride={ride}
          point={heartbeat.point}
          taken={taken?.rideId === ride.id ? taken : null}
          onDropped={keepSeat}
          onBrokenDown={(reported) => changeBreakdown(() => reported)}
        />
      )}
      {isWaiting && (
        <OpenHandovers onTaken={(from) => changeTaken(() => from)} />
      )}
      {isWaiting && <OpenRequests />}
      <StatusCard />
      {profile && !ride && <HeadingHomeCard />}
      {profile && !ride && <TodayStats />}
      {profile && <DemoLocation />}
    </>
  );
  const lastSeen =
    profile?.lastLat != null && profile.lastLng != null
      ? { lat: profile.lastLat, lng: profile.lastLng }
      : null;
  // Riders of a ride taken over wait where it broke down, not at a stop: their card says where.
  const stop = ride && taken?.rideId !== ride.id ? nextStop(ride) : null;
  return (
    <div
      className={
        ride
          ? stop?.isHere
            ? 'home riding here'
            : 'home riding'
          : online
            ? 'home online'
            : 'home'
      }
    >
      <DriverMap
        point={heartbeat.point ?? lastSeen}
        area={offers.held?.offer.destinationArea}
        stop={stop}
      />
      {stop && !stop.isHere && <Way from={heartbeat.point} stop={stop} />}
      <div className="home-sheet">{page}</div>
    </div>
  );
}

/** Over the map: the way to the next stop, in OpenStreetMap. */
function Way({ from, stop }: { from: Point | null; stop: Stop }) {
  const { passenger, kind, point } = stop;
  const place = kind === 'pickup' ? passenger.origin : passenger.destination;
  return (
    <a
      className="way"
      href={directionsLink(from, point)}
      target="_blank"
      rel="noreferrer"
    >
      <Icon name="way" />
      <span>
        <strong>Directions</strong>
        <span>
          To {riderName(passenger)}’s{' '}
          {kind === 'pickup' ? 'pickup' : 'drop-off'}
          {', '}
          {place ?? areaWords(point) ?? 'see the map'}
        </span>
      </span>
    </a>
  );
}
