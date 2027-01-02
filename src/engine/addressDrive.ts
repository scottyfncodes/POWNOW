import { CORRIDOR_PROFILES } from '@/data/corridorProfiles';
import { findOrigin } from '@/data/origins';
import type { CorridorProfile } from '@/domain/corridor';
import type { AccessRoute, GeoPoint, Mountain, Origin } from '@/domain/mountain';
import type { Minutes } from '@/domain/time';
import { haversineMiles } from '@/lib/geo';

/**
 * The drive from an address the app has no researched route for.
 *
 * A straight line at one speed is the wrong shape for this: it prices Boulder to Winter Park at 44
 * minutes, because on a map they are 28 miles apart with the Continental Divide in the way. So an address
 * is measured against the cities whose drives were researched one by one (`data/mountains.ts`):
 *
 *  - Where that city's drive uses a modelled highway, both are driven along it: to the highway, along it to
 *    the mountain's exit. Only the difference between the two is estimated; the rest is the researched time.
 *  - Anywhere else, the researched time is scaled by how much nearer or further the address is.
 *
 * Nearby cities count most, so an address in a city gets that city's own time. It is still an estimate and
 * is labelled as one everywhere it is shown.
 */

/**
 * Minutes per straight-line mile: in town, out of it on a fast road, and through the mountains. Chosen by leaving
 * each Colorado city out and predicting its researched drives from the others (`addressDrive.test.ts`).
 */
const TOWN_MILES = 3;
const TOWN_MINUTES_PER_MILE = 2.4;
const OPEN_MINUTES_PER_MILE = 1.05;
const MOUNTAIN_MINUTES_PER_MILE = 1.9;
/** A city this close is the same drive: its road, its name for it, and its other ways round. */
const SAME_DRIVE_MILES = 45;
/** Softens the weighting so a city a mile away does not drown one five miles away. */
const NEARNESS_PAD_MILES = 3;
/** How finely the highway is walked for the best place to join it. */
const JOIN_STEP_MILES = 2;
/** Someone this close to a ski area up its own side valley comes down that valley to reach the highway. */
const VALLEY_MILES = 12;
const VALLEY_MINUTES = 15;
/** At the foot of a ski area, the road up is the whole drive. */
const AT_THE_FOOT_MILES = 5;

const localMinutes = (a: GeoPoint, b: GeoPoint, openPace = OPEN_MINUTES_PER_MILE): Minutes => {
  const miles = haversineMiles(a, b);
  return Math.min(miles, TOWN_MILES) * TOWN_MINUTES_PER_MILE + Math.max(0, miles - TOWN_MILES) * openPace;
};

/** One way onto the highway: where, and the minutes to get there. */
interface Join {
  marker: number;
  minutes: Minutes;
  /** By the road down a side valley, which is then the only way out. */
  valley?: true;
}

function joins(profile: CorridorProfile, from: GeoPoint, valleys: readonly Mountain[]): Join[] {
  const along = profile.nodes.slice(1).flatMap((b, i) => {
    const a = profile.nodes[i]!;
    const steps = Math.max(1, Math.ceil((b.marker - a.marker) / JOIN_STEP_MILES));
    return Array.from({ length: steps + 1 }, (_, step) => {
      const t = step / steps;
      const point = { lat: a.point.lat + (b.point.lat - a.point.lat) * t, lon: a.point.lon + (b.point.lon - a.point.lon) * t };
      return { marker: a.marker + (b.marker - a.marker) * t, point };
    });
  });
  const highwayMiles = Math.min(...along.map(({ point }) => haversineMiles(from, point)));
  const valley = valleys
    .map((mountain) => ({ mountain, miles: haversineMiles(from, mountain.coordinates), exit: profile.exits[mountain.id] }))
    .filter(({ miles, exit }) => exit !== undefined && exit.minutesBeyond >= VALLEY_MINUTES && miles < Math.min(VALLEY_MILES, highwayMiles))
    .sort((a, b) => a.miles - b.miles)[0];
  if (valley?.exit) return [{ marker: valley.exit.marker, minutes: valley.exit.minutesBeyond, valley: true }];
  const open = (marker: number) => profile.openApproaches.some(([low, high]) => marker >= low && marker <= high);
  return along.map(({ marker, point }) => ({ marker, minutes: localMinutes(from, point, open(marker) ? undefined : MOUNTAIN_MINUTES_PER_MILE) }));
}

const best = (options: readonly Join[], exit: number, profile: CorridorProfile): Join =>
  options
    .map((join) => ({ marker: join.marker, minutes: join.minutes + (Math.abs(join.marker - exit) / profile.freeFlowMph) * 60 }))
    .reduce((a, b) => (b.minutes < a.minutes ? b : a));

/** Where a mountain's drive leaves the highway for someone joining it at `marker`, and the minutes left after that. */
function exitOf(profile: CorridorProfile, mountain: Mountain, corridorId: string, marker: number): { marker: number; beyond: Minutes } | null {
  const exit = profile.exits[mountain.id];
  const use = profile.uses.find((candidate) => candidate.corridorId === corridorId);
  if (!exit || !use) return null;
  const rule = marker > exit.marker ? use.exitFromHigh : use.exitFromLow;
  if (rule === null) return null;
  return { marker: rule === 'by-mountain' ? (marker > exit.marker ? exit.marker : (exit.fromLow ?? exit.marker)) : rule, beyond: exit.minutesBeyond };
}

interface CityDrive {
  miles: number;
  routes: readonly AccessRoute[];
  /** The researched free-flow time by the city's quickest way. */
  known: Minutes;
  /** This address by the same way. */
  minutes: Minutes;
  /** The address is on the same side of the mountain as the city, so the city's road is its road too. */
  sameWay: boolean;
}

/**
 * This address's routes to a mountain, as the nearest researched city drives them, each with its own time.
 * `researched` is the mountain's authored routes; a test leaves one city out to see how well the others predict it.
 */
export function addressRoutes(
  mountain: Mountain,
  origin: Origin,
  nearby: readonly Mountain[],
  researched: readonly AccessRoute[] = mountain.accessRoutes,
  profiles: readonly CorridorProfile[] = CORRIDOR_PROFILES,
): AccessRoute[] {
  const from = origin.coordinates;
  const toMountain = haversineMiles(from, mountain.coordinates);
  const joined = profiles.map((profile) => ({ profile, here: joins(profile, from, nearby) }));

  const drives = [...new Set(researched.map((route) => route.originId))]
    .map((cityId): CityDrive => {
      const routes = researched.filter((route) => route.originId === cityId);
      const main = routes.reduce((a, b) => (b.freeFlowMinutes < a.freeFlowMinutes ? b : a));
      const city = findOrigin(cityId).coordinates;
      const miles = haversineMiles(from, city);
      const known = main.freeFlowMinutes;
      for (const { profile, here } of joined) {
        const use = profile.uses.find((candidate) => candidate.corridorId === main.corridorId);
        const exit = profile.exits[mountain.id];
        if (!use || !exit || use.exceptOrigins?.includes(cityId)) continue;
        const access = (options: readonly Join[]) => {
          const near = best(options, exit.marker, profile);
          const off = exitOf(profile, mountain, main.corridorId, near.marker);
          return off && { side: Math.sign(near.marker - exit.marker), minutes: best(options, off.marker, profile).minutes + off.beyond };
        };
        const ours = access(here);
        const theirs = access(joins(profile, city, nearby));
        if (ours && theirs) return { miles, routes, known, minutes: known + ours.minutes - theirs.minutes, sameWay: ours.side === theirs.side };
      }
      // No modelled highway: scale the researched time, and never by more than the drive between the two places.
      const scaled = known * (toMountain / Math.max(1, haversineMiles(city, mountain.coordinates)));
      const between = localMinutes(from, city);
      const upValley = joined.find(({ here }) => here[0]?.valley);
      if (upValley && miles > VALLEY_MILES) {
        // Out of a side valley there is no straight line to anywhere: down to the highway, and round by the city.
        const out = joins(upValley.profile, city, nearby).reduce((a, b) => (b.minutes < a.minutes ? b : a));
        return { miles, routes, known, minutes: known + out.minutes + best(upValley.here, out.marker, upValley.profile).minutes, sameWay: false };
      }
      return { miles, routes, known, minutes: Math.min(known + between, Math.max(known - between, scaled)), sameWay: true };
    })
    .sort((a, b) => a.miles - b.miles);

  const nearest = drives[0];
  const direct = localMinutes(from, mountain.coordinates, MOUNTAIN_MINUTES_PER_MILE);
  // Beside the highway it is still the exit and the access road, so this is for everyone else.
  const atTheFoot =
    toMountain < AT_THE_FOOT_MILES &&
    nearby.every((other) => other.id === mountain.id || haversineMiles(from, other.coordinates) >= toMountain) &&
    joined.every(({ profile, here }) => here[0]?.valley || !profile.exits[mountain.id]);
  const weight = ({ miles }: CityDrive) => 1 / (miles + NEARNESS_PAD_MILES) ** 2;
  const blended = nearest
    ? drives.reduce((total, drive) => total + drive.minutes * weight(drive), 0) / drives.reduce((total, drive) => total + weight(drive), 0)
    : direct;
  const minutes = atTheFoot ? direct : Math.max(toMountain, blended);

  const route = (like: AccessRoute | undefined, index: number): AccessRoute => {
    const freeFlowMinutes = Math.max(1, Math.round(minutes + (like && nearest ? like.freeFlowMinutes - nearest.known : 0)));
    const share = like ? freeFlowMinutes / like.freeFlowMinutes : 1;
    return {
      id: `${mountain.id}:${origin.id}:${index}`,
      originId: origin.id,
      label: like && nearest && nearest.sameWay && nearest.miles <= SAME_DRIVE_MILES ? like.label : `from ${origin.shortName}`,
      corridorId: like?.corridorId ?? 'local',
      originPoint: from,
      destinationPoint: mountain.coordinates,
      distanceMiles: like ? Math.max(toMountain, like.distanceMiles * share) : toMountain,
      freeFlowMinutes,
      // Snow costs the same pass the same minutes wherever you started; only a shorter drive has less of it.
      stormPenaltyMinutes: Math.round((like?.stormPenaltyMinutes ?? 0) * Math.min(1, share)),
      weatherSensitivity: like?.weatherSensitivity ?? 0.5,
      isPrimary: like?.isPrimary ?? true,
    };
  };
  if (!nearest) return [route(undefined, 0)];
  // Another way round (Loveland Pass, US-285) is the city's own, so only an address on the city's side of town has it.
  const ways = nearest.sameWay && nearest.miles <= SAME_DRIVE_MILES ? nearest.routes : [nearest.routes.find((way) => way.freeFlowMinutes === nearest.known)!];
  return ways.map(route);
}
