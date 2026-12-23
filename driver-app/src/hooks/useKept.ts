import { useCallback, useState } from 'react';
import { loadKept, saveKept } from '@/lib/kept';

/** State that survives a reload on this phone (lib/kept.ts). null forgets it. */
export function useKept<T>(name: string, driverId: number) {
  const [value, setValue] = useState<T | null>(() =>
    loadKept<T>(name, driverId),
  );

  const change = useCallback(
    (update: (kept: T | null) => T | null) => {
      const next = update(loadKept<T>(name, driverId));
      saveKept(name, driverId, next);
      setValue(next);
    },
    [name, driverId],
  );

  return [value, change] as const;
}
