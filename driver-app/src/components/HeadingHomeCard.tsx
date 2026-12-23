'use client';

import { useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useKept } from '@/hooks/useKept';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { formatTime } from '@/lib/messages';
import type { Place } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { PlacePicker } from './PlacePicker';
import { ErrorText } from './ui';

/** Twice a day: only rides that take the driver towards home (R8). */
export function HeadingHomeCard() {
  const { session } = useDriver();
  const { data, error: loadError, reload } = useLoad(api.headingHome);
  const [home, keepHome] = useKept<Place>('home', session.userId);
  const [place, setPlace] = useState(home);
  const { busy, error, run } = useAction();

  function start(to: Place) {
    void run(async () => {
      await api.startHeadingHome(to);
      keepHome(() => to);
      await reload();
    });
  }

  function stop() {
    void run(async () => {
      await api.stopHeadingHome();
      await reload();
    });
  }

  if (!data) {
    return loadError ? (
      <section className="card">
        <h2>Going home?</h2>
        <ErrorText>{loadError}</ErrorText>
      </section>
    ) : null;
  }
  const { active, uses_left } = data;
  return (
    <section className="card">
      <h2>Going home?</h2>
      {active ? (
        <>
          <p>
            You get only rides towards{' '}
            <strong>{active.label ?? 'your home'}</strong>, until{' '}
            {formatTime(active.expires_at)}.
          </p>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={stop}
          >
            Get all rides again
          </button>
        </>
      ) : (
        <>
          <p className="muted">
            Get only rides towards your home.{' '}
            {uses_left === 0
              ? 'You have used it up for today.'
              : `You can do this ${uses_left} more ${uses_left === 1 ? 'time' : 'times'} today.`}
          </p>
          {uses_left > 0 && (
            <>
              <PlacePicker
                label="Where is home?"
                initial={home}
                onChange={setPlace}
              />
              <button
                type="button"
                className="secondary"
                disabled={busy || !place}
                onClick={() => place && start(place)}
              >
                Start going home
              </button>
            </>
          )}
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </section>
  );
}
