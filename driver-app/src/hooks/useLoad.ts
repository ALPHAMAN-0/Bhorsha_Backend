import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/api';
import { createTurns } from '@/lib/turns';
import { useInterval } from './useInterval';

interface Options {
  /** What is being shown, e.g. the chosen period: loads again when it changes. */
  key?: string;
  /** Loads again this often. */
  everyMs?: number | null;
}

/** Reads something from the API for a page: null until the first answer. */
export function useLoad<T>(
  load: () => Promise<T>,
  { key = '', everyMs = null }: Options = {},
) {
  const latest = useRef(load);
  const turns = useRef(createTurns());
  const [shown, setShown] = useState<{ key: string; data: T } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    latest.current = load;
  }, [load]);

  const reload = useCallback(async () => {
    const isNewest = turns.current.take();
    try {
      const data = await latest.current();
      if (isNewest()) {
        setShown({ key, data });
        setError(null);
      }
    } catch (err) {
      if (isNewest()) {
        setError(messageOf(err));
      }
    }
  }, [key]);

  useEffect(() => {
    void reload();
  }, [reload]);
  useInterval(() => void reload(), everyMs);

  return { data: shown?.key === key ? shown.data : null, error, reload };
}
