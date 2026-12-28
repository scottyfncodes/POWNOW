import type { Origin } from '@/domain/mountain';

/**
 * Starting points. POW NOW optimises HOME → MOUNTAIN → SNOW → MOUNTAIN → HOME,
 * so "where you sleep" is an input to the recommendation, not a setting.
 *
 * The cities with hand-authored routes. Someone who types one of these starts
 * from it; every other address or town is routed from its own coordinates.
 */
export const ORIGINS: Origin[] = [
  { id: 'denver', name: 'Denver', shortName: 'Denver', coordinates: { lat: 39.7392, lon: -104.9903 } },
  { id: 'boulder', name: 'Boulder', shortName: 'Boulder', coordinates: { lat: 40.015, lon: -105.2705 } },
  { id: 'fort-collins', name: 'Fort Collins', shortName: 'Fort Collins', coordinates: { lat: 40.5853, lon: -105.0844 } },
  { id: 'colorado-springs', name: 'Colorado Springs', shortName: 'Colo. Springs', coordinates: { lat: 38.8339, lon: -104.8214 } },
  { id: 'durango', name: 'Durango', shortName: 'Durango', coordinates: { lat: 37.2753, lon: -107.8801 } },
  { id: 'frisco', name: 'Frisco (Summit County)', shortName: 'Frisco', coordinates: { lat: 39.5744, lon: -106.0973 } },
  { id: 'grand-junction', name: 'Grand Junction', shortName: 'Grand Jct.', coordinates: { lat: 39.0639, lon: -108.5506 } },
  { id: 'salt-lake-city', name: 'Salt Lake City', shortName: 'SLC', coordinates: { lat: 40.7608, lon: -111.891 } },
  { id: 'ogden', name: 'Ogden', shortName: 'Ogden', coordinates: { lat: 41.223, lon: -111.9738 } },
  { id: 'las-vegas', name: 'Las Vegas', shortName: 'Las Vegas', coordinates: { lat: 36.1699, lon: -115.1398 } },
  { id: 'albuquerque', name: 'Albuquerque', shortName: 'Albuquerque', coordinates: { lat: 35.0844, lon: -106.6504 } },
  { id: 'santa-fe', name: 'Santa Fe', shortName: 'Santa Fe', coordinates: { lat: 35.687, lon: -105.9378 } },
  { id: 'san-francisco', name: 'San Francisco Bay Area', shortName: 'Bay Area', coordinates: { lat: 37.7749, lon: -122.4194 } },
  { id: 'sacramento', name: 'Sacramento', shortName: 'Sacramento', coordinates: { lat: 38.5816, lon: -121.4944 } },
  { id: 'reno', name: 'Reno', shortName: 'Reno', coordinates: { lat: 39.5296, lon: -119.8138 } },
  { id: 'fresno', name: 'Fresno', shortName: 'Fresno', coordinates: { lat: 36.7378, lon: -119.7871 } },
  { id: 'los-angeles', name: 'Los Angeles', shortName: 'LA', coordinates: { lat: 34.0522, lon: -118.2437 } },
  { id: 'san-diego', name: 'San Diego', shortName: 'San Diego', coordinates: { lat: 32.7157, lon: -117.1611 } },
];

/** The states the mountains are in, by name. */
export const ORIGIN_STATE_LABELS: Record<string, string> = {
  CA: 'California',
  CO: 'Colorado',
  NM: 'New Mexico',
  UT: 'Utah',
};

export const findOrigin = (id: string): Origin =>
  ORIGINS.find((origin) => origin.id === id) ?? (ORIGINS[0] as Origin);

/** The stable id every GPS-based origin carries, regardless of the actual coordinate. */
export const GPS_ORIGIN_ID = 'gps';

export const isManualCityOrigin = (originId: string): boolean =>
  ORIGINS.some((origin) => origin.id === originId);

/**
 * The user's exact GPS fix, used directly as the routing origin — never
 * snapped to whichever of the manual cities happens to be closest. Every
 * mountain's live route to this point is computed by `engine/routing.ts`
 * from these coordinates and handed to Google Routes as-is.
 */
export const gpsOrigin = (latitude: number, longitude: number): Origin => ({
  id: GPS_ORIGIN_ID,
  name: 'Your current location',
  shortName: 'your location',
  coordinates: { lat: latitude, lon: longitude },
});

/** The id every typed address, town or ZIP carries when it isn't one of the cities above. */
export const PLACE_ORIGIN_ID = 'place';

/** A looked-up place as a starting point: routed from its own coordinates, exactly as a GPS fix is. */
export const placeOrigin = ({ name, shortName, lat, lon }: { name: string; shortName: string; lat: number; lon: number }): Origin => ({
  id: PLACE_ORIGIN_ID,
  name,
  shortName,
  coordinates: { lat, lon },
});
