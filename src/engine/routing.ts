import { MOUNTAINS } from '@/data/mountains';
import { isManualCityOrigin } from '@/data/origins';
import { type AccessRoute, type Mountain, type Origin, routesFrom } from '@/domain/mountain';
import { haversineMiles } from '@/lib/geo';
import { addressRoutes } from './addressDrive';

/**
 * The location/origin abstraction: turns *any* origin — one of the
 * hand-authored manual cities, a typed address, or a live GPS fix — into the same
 * `AccessRoute[]` shape every downstream consumer (`engine/inputs.ts`,
 * `engine/plan.ts`, both traffic providers) already knows how to route.
 * Neither caller needs to know which kind of origin it received.
 *
 * Manual cities keep their exact, unmodified pre-authored routes (including
 * a mountain having *no* route from a given city — Purgatory has none from
 * Denver, deliberately). Any other origin — an address or a GPS coordinate — has
 * no pre-authored data, so `addressDrive.ts` estimates its drive from the
 * researched ones. The route still runs from the address's own coordinates:
 * this is the one place a GPS fix could be snapped to a city, and it isn't.
 */
export function resolveAccessRoutes(mountain: Mountain, origin: Origin): AccessRoute[] {
  if (isManualCityOrigin(origin.id)) return routesFrom(mountain, origin.id);
  return addressRoutes(mountain, origin, MOUNTAINS);
}

/**
 * How far, as the crow flies, a GPS rider's candidate mountains can be. A
 * route can be synthesized to *any* mountain, but the dataset now spans four
 * states, and a rider standing in Denver should not have every California
 * resort planned (and, live, routed through Google) to be told the drive is
 * long. 300 miles keeps everything a Colorado day trip has ever meant —
 * Denver to Telluride or Taos — and leaves Salt Lake and the Sierra out.
 */
export const GPS_REACH_MILES = 300;
/** A GPS fix nowhere near any mountain still gets an answer: the nearest few. */
const GPS_FALLBACK_COUNT = 5;

/**
 * The mountains that compete for a day from this origin. A manual city
 * competes exactly the mountains it has hand-authored routes to; a GPS fix
 * competes every mountain within `GPS_REACH_MILES`, or — standing in Kansas
 * — the nearest handful, rather than nothing.
 */
export function mountainsInReach(mountains: Mountain[], origin: Origin): Mountain[] {
  if (isManualCityOrigin(origin.id)) {
    return mountains.filter((mountain) => routesFrom(mountain, origin.id).length > 0);
  }
  const byDistance = mountains
    .map((mountain) => ({ mountain, miles: haversineMiles(origin.coordinates, mountain.coordinates) }))
    .sort((a, b) => a.miles - b.miles);
  const near = byDistance.filter((entry) => entry.miles <= GPS_REACH_MILES);
  return (near.length > 0 ? near : byDistance.slice(0, GPS_FALLBACK_COUNT)).map((entry) => entry.mountain);
}
