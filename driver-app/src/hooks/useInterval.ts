import { useEffect, useRef } from 'react';

/** Calls the latest callback every delayMs; null stops it. */
export function useInterval(
  callback: () => void,
  delayMs: number | null,
): void {
  const saved = useRef(callback);

  useEffect(() => {
    saved.current = callback;
  }, [callback]);

  useEffect(() => {
    if (delayMs === null) {
      return;
    }
    const id = setInterval(() => saved.current(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);
}
