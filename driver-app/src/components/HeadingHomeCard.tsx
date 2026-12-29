'use client';

import { useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useKept } from '@/hooks/useKept';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { formatTime } from '@/lib/messages';
import type { Place } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { Icon } from './Icon';
import { PlacePicker } from './PlacePicker';
import { ErrorText } from './ui';

/** Twice a day: only rides that take the driver towards home (R8). */
export function HeadingHomeCard() {
  const { session } = useDriver();
  const { data, error: loadError, reload } = useLoad(api.headingHome);
  const [home, keepHome] = useKept<Place>('home', session.userId);
  const [place, setPlace] = useState(home);
  const [choosing, setChoosing] = useState(false);
  const { busy, error, run } = useAction();

  function start(to: Place) {
    void run(async () => {
      await api.startHeadingHome(to);
      keepHome(() => to);
      setChoosing(false);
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
    return <ErrorText>{loadError}</ErrorText>;
  }
  const { active, uses_left } = data;
  const canStart = uses_left > 0;

  function flip() {
    if (active) {
      stop();
    } else if (home) {
      start(home);
    } else {
      setChoosing(!choosing);
    }
  }

  return (
    <section className="heading">
      <div className="heading-row">
        <span className="tile">
          <Icon name="home" />
        </span>
        <div className="doc-text">
          <h3 id="heading-home">Heading home</h3>
          <span>
            {active
              ? `Only rides towards ${active.label ?? 'your home'}, until ${formatTime(active.expires_at)}`
              : canStart
                ? `Only rides towards ${home?.label ?? 'your home'} · ${uses_left} left today`
                : 'Used up for today'}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={active !== null}
          aria-labelledby="heading-home"
          disabled={busy || (!active && !canStart)}
          onClick={flip}
        />
      </div>
      {!active && canStart && home && !choosing && (
        <button
          type="button"
          className="plain"
          onClick={() => setChoosing(true)}
        >
          Change where home is
        </button>
      )}
      {!active && canStart && choosing && (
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
            Start heading home
          </button>
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </section>
  );
}
