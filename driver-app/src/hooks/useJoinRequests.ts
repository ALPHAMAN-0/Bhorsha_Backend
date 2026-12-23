import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client';
import { createTurns } from '@/lib/turns';
import type { JoinRequest } from '@/lib/types';
import { useInterval } from './useInterval';

/** A rider who asks to join waits only 12 seconds, and the socket doesn't tell of them. */
const FAST_MS = 3_000;
const SLOW_MS = 10_000;

/**
 * Riders asking to join this driver, and the driver's own invites. expecting: someone may ask or
 * answer any moment (a shared ride with a free seat, an open route offer).
 */
export function useJoinRequests(working: boolean, expecting: boolean) {
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const answered = useRef(new Set<number>());
  const turns = useRef(createTurns());

  const poll = useCallback(async () => {
    const isNewest = turns.current.take();
    try {
      const all = await api.joinRequests();
      if (isNewest()) {
        setRequests(all.filter((r) => !answered.current.has(r.id)));
      }
    } catch {
      // The next poll tries again; the shell already says when the API can't be reached.
    }
  }, []);

  const inviting = requests.some(
    (r) => r.initiated_by === 'DRIVER' && r.status === 'PENDING',
  );
  useEffect(() => {
    if (working) {
      void poll();
    } else {
      setRequests([]);
    }
  }, [working, poll]);
  useInterval(
    () => void poll(),
    working ? (expecting || inviting ? FAST_MS : SLOW_MS) : null,
  );

  /** Takes an answered request off the screen at once. */
  const close = useCallback((requestId: number) => {
    answered.current.add(requestId);
    setRequests((all) => all.filter((r) => r.id !== requestId));
  }, []);

  return { requests, poll, close };
}

export type JoinRequests = ReturnType<typeof useJoinRequests>;
