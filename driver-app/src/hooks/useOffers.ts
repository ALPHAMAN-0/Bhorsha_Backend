import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { heldOffer, splitOpenRides, type TimedOffer } from '@/lib/offers';
import { createTurns } from '@/lib/turns';
import type { Offer, OfferEnd, OpenRide } from '@/lib/types';
import { useInterval } from './useInterval';

/**
 * Rides this driver can take: dispatch's offer, or the open list when dispatch is off. The API is
 * asked every everyMs (null: not now); the socket only brings an offer sooner.
 */
export function useOffers(
  everyMs: number | null,
  onEnded: (reason: OfferEnd) => void,
) {
  const [held, setHeld] = useState<TimedOffer | null>(null);
  const [list, setList] = useState<OpenRide[]>([]);
  const [error, setError] = useState<string | null>(null);
  const closed = useRef(new Set<number>());
  const turns = useRef(createTurns());
  const looking = everyMs !== null;

  const show = useCallback((offer: Offer | null) => {
    const now = Date.now();
    const open = offer && !closed.current.has(offer.offerId) ? offer : null;
    setHeld((before) => heldOffer(before, open, now));
  }, []);

  const poll = useCallback(async () => {
    const isNewest = turns.current.take();
    try {
      const { offer, list: open } = splitOpenRides(await api.openRides());
      if (isNewest()) {
        show(offer);
        setList(open);
        setError(null);
      }
    } catch (err) {
      if (isNewest()) {
        setError(messageOf(err));
      }
    }
  }, [show]);

  useEffect(() => {
    if (looking) {
      void poll();
      return;
    }
    turns.current.take()(); // an answer still on its way is no longer wanted
    setHeld(null);
    setList([]);
    setError(null);
  }, [looking, poll]);
  useInterval(() => void poll(), everyMs);

  /** From the socket. It counts as the newest answer: a poll sent before it doesn't have it yet. */
  const received = useCallback(
    (offer: Offer) => {
      turns.current.take()();
      show(offer);
    },
    [show],
  );

  /** Answered, or over: it must not come back with an answer that is still on its way. */
  const close = useCallback((offerId: number) => {
    closed.current.add(offerId);
    setHeld((before) => (before?.offer.offerId === offerId ? null : before));
  }, []);

  const ended = useCallback(
    (offerId: number, reason: OfferEnd) => {
      if (!closed.current.has(offerId)) {
        close(offerId);
        onEnded(reason);
      }
    },
    [close, onEnded],
  );

  useEffect(() => {
    if (!held) {
      return;
    }
    const timer = setTimeout(
      () => ended(held.offer.offerId, 'EXPIRED'),
      held.endsAt - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [held, ended]);

  return { held, list, error, poll, received, close, ended };
}

export type Offers = ReturnType<typeof useOffers>;
