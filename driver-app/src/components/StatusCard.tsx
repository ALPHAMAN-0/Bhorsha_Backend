'use client';

import Link from 'next/link';
import { useAction } from '@/hooks/useAction';
import type { Heartbeat } from '@/hooks/useHeartbeat';
import { areaWords } from '@/lib/places';
import { useDriver } from './DriverProvider';
import { Icon } from './Icon';
import { PlacePicker } from './PlacePicker';
import { ErrorText } from './ui';

/** The online/offline switch, and where the app says the driver is. */
export function StatusCard() {
  const { profile, online, setStatus, heartbeat, ride, offers } = useDriver();
  const { busy, error, run } = useAction();
  if (!profile) {
    return null;
  }
  const verified = profile.verification === 'VERIFIED';
  // Rides come only to a driver whose location went out.
  const looking =
    online &&
    !ride &&
    heartbeat.lastSentAt !== null &&
    !heartbeat.sendError &&
    !offers.error;

  return (
    <section className={ride ? 'card' : 'status'}>
      <h2>
        {looking
          ? 'Looking for rides nearby'
          : online
            ? 'You are online'
            : 'You are offline'}
      </h2>
      {(online || ride) && <LocationLine heartbeat={heartbeat} />}
      {looking && <div className="looking" aria-hidden="true" />}
      {!verified && (
        <p className="notice">
          {profile.verification === 'REJECTED'
            ? `Your papers were rejected: ${profile.rejectionReason ?? 'ask the Bhorsha team'}.`
            : 'We are still checking your papers. You can go online after that.'}{' '}
          <Link href="/papers/">See your papers</Link>
        </p>
      )}
      {!online && verified && (
        <p className="muted">Go online to start getting ride requests.</p>
      )}
      <button
        type="button"
        className={online ? 'outline wide' : 'wide'}
        disabled={busy || (!online && !verified)}
        onClick={() => void run(() => setStatus(online ? 'OFFLINE' : 'ONLINE'))}
      >
        <Icon name="power" />
        {online ? 'Go offline' : 'Go online'}
      </button>
      <ErrorText>{error}</ErrorText>
      {!online && !ride && verified && heartbeat.gpsError && (
        <p className="notice">{heartbeat.gpsError}</p>
      )}
    </section>
  );
}

/** With the seconds: it shows that the location keeps going out. */
const clockTime = (at: Date) =>
  at.toLocaleTimeString('en-GB', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

function LocationLine({ heartbeat }: { heartbeat: Heartbeat }) {
  const { point, gpsError, sendError, lastSentAt } = heartbeat;
  return (
    <>
      {point ? (
        <p className="muted">
          {areaWords(point) ??
            `At ${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}`}
          {lastSentAt && ` · sent at ${clockTime(lastSentAt)}`}
        </p>
      ) : (
        <p className="notice">
          Looking for your location. Without it you go offline after 2 minutes.
        </p>
      )}
      {(gpsError ?? sendError) && (
        <p className="error">{gpsError ?? sendError}</p>
      )}
    </>
  );
}

/** For a laptop with no GPS: choose where the "car" is. */
export function DemoLocation() {
  const { demoPlace, setDemoPlace } = useDriver();
  return (
    <details>
      <summary>
        {demoPlace ? `Demo location: ${demoPlace.label}` : 'No GPS?'}
      </summary>
      <PlacePicker
        label="Use this location for a demo"
        initial={demoPlace}
        onChange={(place) => place && setDemoPlace(place)}
      />
      {demoPlace && (
        <button
          type="button"
          className="secondary"
          onClick={() => setDemoPlace(null)}
        >
          Use GPS again
        </button>
      )}
    </details>
  );
}
