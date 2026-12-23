import { useReducer } from 'react';
import { useInterval } from './useInterval';

/**
 * The time, shown again once a second while running. clock is Date.now, or serverClock.now for a
 * countdown to a time the API gave. It is read at every render, so a countdown that has just come
 * up never starts from an old time.
 */
export function useNow(clock: () => number, running = true): number {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useInterval(tick, running ? 1_000 : null);
  return clock();
}
