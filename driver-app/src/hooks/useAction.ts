import { useCallback, useRef, useState } from 'react';
import { messageOf } from '@/lib/api';

/** One button's work: busy while it runs, and the API's refusal in words. */
export function useAction() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Resolves to true when the action went through. A second tap meanwhile does nothing. */
  const run = useCallback(
    async (action: () => Promise<unknown>): Promise<boolean> => {
      if (running.current) {
        return false;
      }
      running.current = true;
      setBusy(true);
      setError(null);
      try {
        await action();
        return true;
      } catch (err) {
        setError(messageOf(err));
        return false;
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [],
  );

  return { busy, error, setError, run };
}
