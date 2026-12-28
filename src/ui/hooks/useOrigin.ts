import { useCallback, useState } from 'react';
import { GPS_ORIGIN_ID, PLACE_ORIGIN_ID, findOrigin, isManualCityOrigin, placeOrigin } from '@/data/origins';
import type { Origin } from '@/domain/mountain';

/** Named for the app's old name on purpose: renaming it would wipe every saved setting. */
export const ORIGIN_STORAGE_KEY = 'snownow.originId';
/** The one address, town or ZIP last set, when it isn't a city the app knows by id. */
export const PLACE_STORAGE_KEY = 'snownow.place';

const readStoredOrigin = (): Origin | null => {
  try {
    const id = window.localStorage.getItem(ORIGIN_STORAGE_KEY);
    if (id && isManualCityOrigin(id)) return findOrigin(id);
    if (id !== PLACE_ORIGIN_ID) return null;
    const { name, shortName, lat, lon } = JSON.parse(window.localStorage.getItem(PLACE_STORAGE_KEY) ?? 'null') ?? {};
    const sound = typeof name === 'string' && typeof shortName === 'string' && Number.isFinite(lat) && Number.isFinite(lon);
    return sound && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? placeOrigin({ name, shortName, lat, lon }) : null;
  } catch {
    return null;
  }
};

const storeOrigin = ({ id, name, shortName, coordinates }: Origin) => {
  try {
    if (id === PLACE_ORIGIN_ID) window.localStorage.setItem(PLACE_STORAGE_KEY, JSON.stringify({ name, shortName, ...coordinates }));
    // One address at most is ever kept, and none once a city takes its place.
    else window.localStorage.removeItem(PLACE_STORAGE_KEY);
    window.localStorage.setItem(ORIGIN_STORAGE_KEY, id);
  } catch {
    // Private mode or blocked storage: the choice still holds for this visit.
  }
};

/**
 * Where you're starting from, remembered between visits. `null` until someone
 * says: the app never assumes a city on a rider's behalf.
 *
 * An address someone typed is kept on this device, and the sheet says so. A
 * GPS fix is used for the current visit and never persisted: yesterday's
 * location isn't today's, and nobody asked for it to be written down. Picking
 * GPS leaves the last place set as the fallback for next time.
 */
export function useOrigin(): [Origin | null, (origin: Origin) => void] {
  const [origin, setOriginState] = useState<Origin | null>(readStoredOrigin);

  const setOrigin = useCallback((next: Origin) => {
    setOriginState(next);
    if (next.id !== GPS_ORIGIN_ID) storeOrigin(next);
  }, []);

  return [origin, setOrigin];
}
