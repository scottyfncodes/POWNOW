import { resolveEnvironment } from '@/config/env';
import { ORIGINS, placeOrigin } from '@/data/origins';
import type { Origin } from '@/domain/mountain';
import { fetchJson } from './http';
import { haversineMiles } from './geo';

/** One answer from `POST /api/places` (server/places.mjs). */
interface Place {
  name: string;
  label: string;
  lat: number;
  lon: number;
  /** A street address rather than a town. */
  exact: boolean;
}

/** What someone typed might be, as starting points to choose from. */
export interface PlaceMatch {
  label: string;
  origin: Origin;
}

/** A town's own center can sit a few miles from the one POW NOW routes from. */
const SAME_TOWN_MILES = 15;

/**
 * A town POW NOW has hand-measured routes from uses them. Only the town itself:
 * a street address in Denver, or a town beside it, starts from its own point.
 */
function originFor(place: Place): Origin {
  const point = { lat: place.lat, lon: place.lon };
  const known =
    !place.exact && ORIGINS.find((city) => city.name.startsWith(place.name) && haversineMiles(city.coordinates, point) < SAME_TOWN_MILES);
  return known || placeOrigin({ name: place.label, shortName: place.name, ...point });
}

/** The cities POW NOW already knows, by name: all there is without a proxy. */
function knownCities(query: string): PlaceMatch[] {
  const town = query.split(',')[0]!.trim().toLowerCase();
  return ORIGINS.filter((city) => city.name.toLowerCase().startsWith(town) || city.shortName.toLowerCase() === town).map((origin) => ({
    label: origin.name,
    origin,
  }));
}

/** "SLC", "LA", "Bay Area": names the app uses that a geocoder doesn't know. */
const byNickname = (query: string): Origin | undefined =>
  ORIGINS.find((city) => city.shortName.toLowerCase() === query.toLowerCase() && !city.name.startsWith(city.shortName));

const isPlace = (value: unknown): value is Place => {
  const place = value as Place | null;
  return typeof place?.name === 'string' && typeof place.label === 'string' && Number.isFinite(place.lat) && Number.isFinite(place.lon);
};

/** True when a street address can be looked up; the demo has no server to ask. */
export const canFindAddresses = (): boolean => resolveEnvironment().proxyConfigured;

/** An address, a town or a ZIP → the places it could be, best first. Throws when the lookup can't be reached. */
export async function findPlaces(typed: string): Promise<PlaceMatch[]> {
  const query = typed.replace(/\s+/g, ' ').trim();
  const nickname = byNickname(query);
  if (nickname) return [{ label: nickname.name, origin: nickname }];

  const { proxyConfigured, trafficApiBaseUrl } = resolveEnvironment();
  if (!proxyConfigured) return knownCities(query);
  const answer = await fetchJson<{ places?: unknown }>(`${trafficApiBaseUrl}/api/places`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    timeoutMs: 12_000,
  });
  if (!Array.isArray(answer.places)) throw new Error('Unrecognized answer from /api/places.');
  return answer.places.filter(isPlace).map((place) => ({ label: place.label, origin: originFor(place) }));
}
