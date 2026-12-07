'use client';

import { type FormEvent, useState } from 'react';
import type { Heartbeat } from '@/hooks/useHeartbeat';
import type { DriverProfile, Point } from '@/lib/types';

interface Props {
  profile: DriverProfile;
  heartbeat: Heartbeat;
  busy: boolean;
  demoPoint: Point | null;
  onToggle: () => void;
  onDemoPoint: (point: Point | null) => void;
}

/** Online/offline switch, and where the app says the driver is. */
export function StatusCard({
  profile,
  heartbeat,
  busy,
  demoPoint,
  onToggle,
  onDemoPoint,
}: Props) {
  const online = profile.status === 'ONLINE';
  const verified = profile.verification === 'VERIFIED';

  return (
    <section className="card">
      <div className="row">
        <h2>Status</h2>
        <span className={online ? 'badge online' : 'badge'}>
          {profile.status}
        </span>
      </div>

      {!verified && (
        <p className="notice">
          {profile.verification === 'REJECTED'
            ? `Your documents were rejected: ${profile.rejectionReason ?? 'see the admin team'}.`
            : 'An admin has not verified you yet. You can go online after that.'}
        </p>
      )}

      <button
        type="button"
        className={online ? 'secondary' : undefined}
        disabled={busy || (!online && !verified)}
        onClick={onToggle}
      >
        {online ? 'Go offline' : 'Go online'}
      </button>

      {online && <LocationLine heartbeat={heartbeat} />}
      <DemoLocation demoPoint={demoPoint} onDemoPoint={onDemoPoint} />
    </section>
  );
}

function LocationLine({ heartbeat }: { heartbeat: Heartbeat }) {
  const { point, gpsError, sendError, lastSentAt } = heartbeat;
  return (
    <>
      {point ? (
        <p className="muted">
          Location {point.lat.toFixed(5)}, {point.lng.toFixed(5)}
          {lastSentAt && ` · sent ${lastSentAt.toLocaleTimeString()}`}
        </p>
      ) : (
        <p className="notice">
          Waiting for your location… With no location for 2 minutes, the server
          sets you offline.
        </p>
      )}
      {gpsError && <p className="error">GPS: {gpsError}</p>}
      {sendError && (
        <p className="error">Could not send location: {sendError}</p>
      )}
    </>
  );
}

/** For a laptop with no GPS: type where the "car" is. */
function DemoLocation({
  demoPoint,
  onDemoPoint,
}: {
  demoPoint: Point | null;
  onDemoPoint: (point: Point | null) => void;
}) {
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const point = { lat: Number(lat), lng: Number(lng) };
    const valid =
      lat.trim() !== '' &&
      lng.trim() !== '' &&
      Math.abs(point.lat) <= 90 &&
      Math.abs(point.lng) <= 180;
    if (!valid) {
      setError('Latitude is -90 to 90 and longitude -180 to 180.');
      return;
    }
    setError(null);
    onDemoPoint(point);
  }

  if (demoPoint) {
    return (
      <div className="row">
        <span className="muted">Using a demo location</span>
        <button
          type="button"
          className="secondary"
          onClick={() => onDemoPoint(null)}
        >
          Use GPS
        </button>
      </div>
    );
  }
  return (
    <details>
      <summary className="muted">No GPS? Use a demo location</summary>
      <form className="row" onSubmit={submit}>
        <input
          aria-label="Latitude"
          placeholder="23.7806"
          inputMode="decimal"
          value={lat}
          onChange={(e) => setLat(e.target.value)}
        />
        <input
          aria-label="Longitude"
          placeholder="90.4070"
          inputMode="decimal"
          value={lng}
          onChange={(e) => setLng(e.target.value)}
        />
        <button type="submit">Use</button>
      </form>
      {error && <p className="error">{error}</p>}
    </details>
  );
}
