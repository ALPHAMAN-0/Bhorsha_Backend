'use client';

import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { api } from '@/lib/client';
import { ErrorText } from './ui';

const STARS = [1, 2, 3, 4, 5];

interface Props {
  rideId: number;
  riderId: number;
  rider: string;
  onRated: (stars: number) => void;
}

/** One to five stars for a rider after their trip. */
export function RateRider({ rideId, riderId, rider, onRated }: Props) {
  const [stars, setStars] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const { busy, error, run } = useAction();

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stars === null) {
      return;
    }
    void run(async () => {
      await api.rate(rideId, riderId, stars, comment.trim() || undefined);
      onRated(stars);
    });
  }

  return (
    <form className="stack" onSubmit={send}>
      <fieldset className="stars">
        <legend>How was {rider}?</legend>
        {STARS.map((n) => (
          <label key={n} className={n <= (stars ?? 0) ? 'lit' : undefined}>
            <input
              type="radio"
              name={`stars-${rideId}-${riderId}`}
              className="sr-only"
              checked={stars === n}
              onChange={() => setStars(n)}
            />
            <span aria-hidden="true">★</span>
            <span className="sr-only">{n === 1 ? '1 star' : `${n} stars`}</span>
          </label>
        ))}
      </fieldset>
      {stars !== null && (
        <>
          <label>
            Anything to add? (optional)
            <input
              maxLength={500}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </label>
          <button type="submit" className="secondary" disabled={busy}>
            Send rating
          </button>
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </form>
  );
}
