import { useCallback, useState } from 'react';
import { findOrigin, isManualCityOrigin } from '@/data/origins';
import type { Origin } from '@/domain/mountain';

/** Named for the app's old name on purpose: renaming it would wipe every saved setting. */
export const ORIGIN_STORAGE_KEY = 'snownow.originId';

const readStoredOriginId = (): string | null => {
  try {
    return window.localStorage.getItem(ORIGIN_STORAGE_KEY);
  } catch {
    return null;
  }
};

const storeOriginId = (id: string) => {
  try {
    window.localStorage.setItem(ORIGIN_STORAGE_KEY, id);
  } catch {
    // Private mode or blocked storage: the choice still holds for this visit.
  }
};

/**
 * Where you're starting from, remembered between visits. `null` until someone
 * says: the app never assumes a city on a rider's behalf.
 *
 * Only a manual city is ever written to storage. A GPS fix is used for the
 * current visit and never persisted — exact coordinates don't belong on disk,
 * and yesterday's location isn't today's anyway. Picking GPS leaves the last
 * chosen city in place as the fallback for next time.
 */
export function useOrigin(): [Origin | null, (origin: Origin) => void] {
  const [origin, setOriginState] = useState<Origin | null>(() => {
    const stored = readStoredOriginId();
    return stored && isManualCityOrigin(stored) ? findOrigin(stored) : null;
  });

  const setOrigin = useCallback((next: Origin) => {
    setOriginState(next);
    if (isManualCityOrigin(next.id)) storeOriginId(next.id);
  }, []);

  return [origin, setOrigin];
}
