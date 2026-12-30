import { CORRIDOR_PROFILES } from '@/data/corridorProfiles';
import { corridorFor } from '@/data/corridors';
import type { WeatherAlert } from '@/domain/alerts';
import { OUTLOOK_CONFIG, ROAD_REPORT } from '@/config/outlook';
import type { CorridorProfile, CorridorReading, CorridorSegment } from '@/domain/corridor';
import type { DriveHour, DriveWeather } from '@/domain/driveWeather';
import type { DriveDirection } from '@/domain/outlook';
import type { CrowdCurve, MountainWeather, OperationsReport, TravelCurve } from '@/domain/conditions';
import type { DateKey } from '@/domain/dates';
import { daysBetween } from '@/domain/dates';
import { type AccessRoute, type Mountain, type Origin } from '@/domain/mountain';
import type { ParkingInfo } from '@/domain/parking';
import type { TicketPrice } from '@/domain/pricing';
import { type Availability, unavailable } from '@/domain/provenance';
import { isImpassable, ROAD_DELAY_FACTOR, type RoadStatus } from '@/domain/road';
import { clamp01 } from '@/domain/time';
import { ROUTE_ESTIMATE_PROVIDER } from '@/domain/plan';
import type { SnowpackObservation } from '@/domain/snowpack';
import type { MinuteOfDay } from '@/domain/time';
import type { ProviderContext, ProviderRegistry } from '@/providers/types';
import { type CorridorLeg, corridorLeg, type DriveStop, readingFor, readingWeight, stopsAlong, stretchOf, withReading } from './corridor';
import { AT_MOUNTAIN, mountainHours, roadFactorAt } from './driveWeather';
import { resolveAccessRoutes } from './routing';
import { bestCurve } from './travel';

/**
 * Everything the engine needs about one mountain on one day, with each piece
 * independently allowed to be missing. A dead lift-status feed lowers our
 * confidence; it does not take the whole recommendation down.
 */
export interface DayInputs {
  mountain: Mountain;
  origin: Origin;
  date: DateKey;
  horizonDays: number;
  isToday: boolean;
  /** The wall-clock minute the plan was made at. Optional so hand-built inputs (tests) can leave it out. */
  now?: MinuteOfDay;
  weather: Availability<MountainWeather>;
  /** Measured snowpack at the nearest station — a separate witness from the weather model. */
  snowpack: Availability<SnowpackObservation>;
  operations: Availability<OperationsReport>;
  crowds: Availability<CrowdCurve>;
  ticket: Availability<TicketPrice>;
  /** Official alerts (NWS in the US). Not a score factor; `engine/risks.ts` turns warnings into named risks. */
  alerts: Availability<WeatherAlert[]>;
  /** Parking rules/status. Supplements the plan; scoring never reads this — see `domain/parking.ts`. */
  parking: Availability<ParkingInfo>;
  outbound: Availability<TravelCurve>;
  inbound: Availability<TravelCurve>;
  /** Every route considered, so the UI can talk about alternatives. */
  outboundOptions: TravelCurve[];
  inboundOptions: TravelCurve[];
  routes: AccessRoute[];
  /**
   * Routes that were reachable in every other sense but got dropped because
   * an authoritative road-condition source reported that corridor closed.
   * Kept around only so the caveat can name the road, not the mountain.
   */
  closedCorridors: string[];
  /**
   * Road status for the primary route's corridor, kept only so the "data
   * sources" disclosure can show a Roads row — scoring and the optimiser
   * never read this directly; `closedCorridors` above is what actually
   * removes a route from consideration.
   */
  primaryRoadStatus: Availability<RoadStatus> | null;
  /**
   * The agency's measured highway times, asked for today when a route here uses a modelled highway;
   * null or absent otherwise. `readings` is the stretch that lies on each leg of the chosen route.
   */
  corridorTimes?: Availability<CorridorSegment[]> | null;
  readings?: { outbound: CorridorReading | null; return: CorridorReading | null };
  /** What is known about the road itself, each way. Absent on hand-built inputs. */
  drive?: DriveInputs;
  usingDemoData: boolean;
}

export interface DriveInputs {
  /** The forecast at the profile's points on this drive. Null when it has none, or the day is too far out to ask. */
  weather: Availability<DriveWeather> | null;
  /** That forecast with the mountain's own as the far end of the drive, by stop id. */
  hours: Record<string, DriveHour[]>;
  /** Official alerts at those points, by point id. A point whose alerts could not be read is absent. */
  alerts: Record<string, WeatherAlert[]>;
  /** The chosen route's piece of modelled highway each way, and the forecast points on it. */
  legs: Record<DriveDirection, { leg: CorridorLeg | null; stops: DriveStop[] }>;
  /** The road, when every route in that direction is reported closed right now. */
  closed: Record<DriveDirection, string | null>;
  /** The usual road, when it is reported closed right now and another way is open. The drive goes around it. */
  detour: Record<DriveDirection, string | null>;
}

export function makeContext(date: DateKey, today: DateKey, now: MinuteOfDay): ProviderContext {
  return { date, today, now, horizonDays: Math.max(0, daysBetween(today, date)) };
}

/** Provider calls are wrapped so a thrown error becomes an honest empty state. */
async function attempt<T>(
  providerId: string,
  run: () => Promise<Availability<T>>,
): Promise<Availability<T>> {
  try {
    return await run();
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Provider request failed.';
    return unavailable<T>(providerId, reason);
  }
}

export async function loadDayInputs(
  registry: ProviderRegistry,
  mountain: Mountain,
  origin: Origin,
  context: ProviderContext,
  profiles: readonly CorridorProfile[] = CORRIDOR_PROFILES,
): Promise<DayInputs> {
  const routes = resolveAccessRoutes(mountain, origin);

  const isToday = context.horizonDays === 0;
  const legs = routes.map((route) => ({ outbound: corridorLeg(route, 'outbound', profiles), return: corridorLeg(route, 'return', profiles) }));
  const asksCorridor = isToday && legs.some((leg) => leg.outbound !== null);

  // Every drive ends at the mountain, whose forecast is already here; a modelled highway adds its own points.
  const atMountain = (share: number): DriveStop => ({ id: AT_MOUNTAIN, name: mountain.name, share });
  const stops = routes.map((route, index) => {
    const { outbound: up, return: home } = legs[index]!;
    return {
      outbound: [...(up ? stopsAlong(up, route, 'outbound') : []), atMountain(1)],
      return: [atMountain(0), ...(home ? stopsAlong(home, route, 'return') : [])],
    };
  });
  const passed = new Set(stops.flatMap((route) => route.outbound.map((stop) => stop.id)));
  const places =
    context.horizonDays <= OUTLOOK_CONFIG.forecastDays ? profiles.flatMap((profile) => profile.weatherPoints.filter((point) => passed.has(point.id))) : [];

  const [weather, snowpack, operations, crowds, ticket, alerts, parking, corridorTimes, driveWeather, driveAlerts, roadStatusResults, rawOutbound, rawInbound] =
    await Promise.all([
      attempt(registry.weather.id, () => registry.weather.getMountainWeather(mountain, context)),
      attempt(registry.snowpack.id, () => registry.snowpack.getSnowpack(mountain, context)),
      attempt(registry.mountain.id, () => registry.mountain.getOperations(mountain, context)),
      attempt(registry.mountain.id, () => registry.mountain.getCrowdForecast(mountain, context)),
      attempt(registry.pricing.id, () => registry.pricing.getTicketPrice(mountain, context)),
      attempt(registry.alerts.id, () => registry.alerts.getAlerts(mountain, context)),
      attempt(registry.parking.id, () => registry.parking.getParkingInfo(mountain, context)),
      asksCorridor ? attempt(registry.corridorTimes.id, () => registry.corridorTimes.getSegments(context)) : null,
      places.length > 0 && registry.weather.getDriveWeather
        ? attempt(registry.weather.id, () => registry.weather.getDriveWeather!(places, context))
        : null,
      Promise.all(
        places.map(async (place) =>
          [place.id, registry.alerts.getAlertsAt ? await attempt(registry.alerts.id, () => registry.alerts.getAlertsAt!(place.point, context)) : null] as const,
        ),
      ),
      Promise.all(
        routes.map(async (route, index) => {
          const leg = legs[index]!.outbound;
          return [
            route.id,
            await attempt(registry.roads.id, () => registry.roads.getCorridorStatus(route.corridorId, context, leg ? stretchOf(leg) : undefined)),
          ] as const;
        }),
      ),
      Promise.all(
        routes.map((route) =>
          attempt(registry.traffic.id, () => registry.traffic.getTravelCurve(route, 'outbound', context)),
        ),
      ),
      Promise.all(
        routes.map((route) =>
          attempt(registry.traffic.id, () => registry.traffic.getTravelCurve(route, 'return', context)),
        ),
      ),
    ]);

  // By route, not by corridor: two drives on "I-70 west" can sit on either side of a closure.
  const roadStatusByRoute = new Map<string, Availability<RoadStatus>>(roadStatusResults);

  const hours: Record<string, DriveHour[]> = {
    ...(driveWeather?.status === 'ok' && driveWeather.data),
    ...(weather.status === 'ok' && { [AT_MOUNTAIN]: mountainHours(weather.data.hourly) }),
  };

  // The highway stretch CDOT is timing right now on each leg. It moves the estimate for the next hour or so
  // (`withReading`), never a live traffic curve, and is shown to the rider as the stretch it is.
  const readingOf = (index: number, direction: 'outbound' | 'return'): CorridorReading | null => {
    const leg = legs[index]?.[direction];
    if (!leg || corridorTimes?.status !== 'ok') return null;
    const { fetchedAt } = corridorTimes.provenance;
    return readingFor(leg, routes[index]!.corridorId, corridorTimes.data, {
      date: context.date,
      now: context.now,
      nowMs: Date.now(),
      checkedAt: fetchedAt ?? new Date().toISOString(),
    });
  };
  const measured = (result: Availability<TravelCurve>, index: number, direction: 'outbound' | 'return'): Availability<TravelCurve> => {
    if (result.status !== 'ok' || result.provenance.provider !== ROUTE_ESTIMATE_PROVIDER) return result;
    const reading = readingOf(index, direction);
    return reading ? { ...result, data: withReading(result.data, reading, context.now, routes[index]!.freeFlowMinutes) } : result;
  };
  /*
   * A route estimate knows the usual rush but not the road. What the road is like comes from the agency's
   * report for a rider leaving about now, and from the forecast after that: a report made at 6 AM says
   * nothing certain about 3 PM, so it fades out (ROAD_REPORT) as the forecast takes over. Either way the
   * estimate takes that share of the route's own storm penalty: nothing on clear pavement, all of it on
   * snow-packed roads. With neither, no adjustment. A stretch the agency is timing already shows what its road
   * costs, so that share of the drive pays nothing more. Live traffic curves are never touched.
   */
  const withRoads = (result: Availability<TravelCurve>, index: number, direction: DriveDirection): Availability<TravelCurve> => {
    const route = routes[index]!;
    if (result.status !== 'ok' || result.provenance.provider !== ROUTE_ESTIMATE_PROVIDER || route.freeFlowMinutes <= 0) return result;
    const status = roadStatusByRoute.get(route.id);
    const report = status?.status === 'ok' ? status.data : null;
    const reading = readingOf(index, direction);
    const timedShare = reading ? clamp01(reading.freeFlowMinutes / route.freeFlowMinutes) : 0;
    const reported = report ? (report.delayFactor ?? ROAD_DELAY_FACTOR[report.condition]) : 0;
    return {
      ...result,
      data: {
        ...result.data,
        roadCondition: report?.condition ?? null,
        samples: result.data.samples.map((sample) => {
          const trust = report ? reportWeight(sample.departure - context.now) : 0;
          const forecast = trust < 1 ? (roadFactorAt(stops[index]![direction], hours, sample.departure, sample.durationMinutes) ?? 0) : 0;
          const untimed = 1 - timedShare * readingWeight(sample.departure - context.now);
          const delay = route.stormPenaltyMinutes * route.weatherSensitivity * (reported * trust + forecast * (1 - trust)) * untimed;
          return delay > 0 ? { ...sample, durationMinutes: Math.round(sample.durationMinutes * (1 + delay / route.freeFlowMinutes)) } : sample;
        }),
      },
    };
  };

  const outboundResults = rawOutbound.map((result, i) => withRoads(measured(result, i, 'outbound'), i, 'outbound'));
  const inboundResults = rawInbound.map((result, i) => withRoads(measured(result, i, 'return'), i, 'return'));

  /*
   * A closure is authoritative: it removes the route from consideration
   * entirely, the same way a route the traffic provider never returned would
   * be removed. This is deliberately not a scoring penalty — the instructions
   * are explicit that a full closure makes a corridor *unavailable*, and the
   * optimiser has no notion of "drive here anyway, badly". Where a road
   * status call itself failed, we do not assume closed *or* clear — the
   * route stays in play exactly as it would if only the traffic provider had
   * been asked, which is the existing, already-correct degrade path.
   */
  const isRouteClosed = (route: AccessRoute, direction: DriveDirection): boolean => {
    const status = roadStatusByRoute.get(route.id);
    if (status?.status !== 'ok' || !isImpassable(status.data)) return false;
    const { closures } = status.data;
    const leg = legs[routes.indexOf(route)]![direction];
    if (!leg || closures.length === 0) return true;
    // Westbound shut at the tunnel stops the drive up and not the drive home.
    const heading = leg.profile.directionLabel[leg.direction].toLowerCase();
    return closures.some((closure) => !closure.direction || closure.road !== leg.profile.highway || heading.startsWith(closure.direction));
  };

  // Named by the road that is shut: Winter Park's corridor is Berthoud Pass, and an I-70 closure is not on it.
  const closedRoadOf = (route: AccessRoute, index: number): string => {
    const status = roadStatusByRoute.get(route.id);
    const shut = status?.status === 'ok' ? status.data.closures.map((closure) => closure.road) : [];
    const highway = legs[index]!.outbound?.profile.highway;
    return highway && shut.length > 0 && shut.every((road) => road === highway) ? highway : corridorFor(route.corridorId).name;
  };
  const closedCorridors = [
    ...new Set(routes.flatMap((route, index) => (isRouteClosed(route, 'outbound') ? [closedRoadOf(route, index)] : []))),
  ];

  /*
   * The drive home is hours off, so a closure that is only on the way home keeps its drive and is told to the
   * rider instead (`engine/outlook.ts`): it may well be open by then. It is dropped when another way home is open,
   * or when nobody can get there in the first place.
   */
  const everyRouteClosed = (direction: DriveDirection) => routes.length > 0 && routes.every((route) => isRouteClosed(route, direction));
  const noWayUp = everyRouteClosed('outbound');
  const noWayHome = everyRouteClosed('return');
  const closed: DriveInputs['closed'] = {
    outbound: noWayUp ? closedCorridors.join(', ') : null,
    return: noWayHome ? [...new Set(routes.map(closedRoadOf))].join(', ') : null,
  };

  const routeById = new Map(routes.map((route) => [route.id, route]));
  const findRoute = (routeId: string) => routeById.get(routeId);

  const openCurves = (results: Availability<TravelCurve>[], direction: DriveDirection) =>
    results.flatMap((r) => (r.status === 'ok' && !isRouteClosed(findRoute(r.data.routeId) as AccessRoute, direction) ? [r.data] : []));
  const outboundOptions = openCurves(outboundResults, 'outbound');
  const inboundOptions = noWayHome && !noWayUp ? inboundResults.flatMap((r) => (r.status === 'ok' ? [r.data] : [])) : openCurves(inboundResults, 'return');

  const pickBest = (
    options: TravelCurve[],
    results: Availability<TravelCurve>[],
    shut: string | null,
  ): Availability<TravelCurve> => {
    const chosen = bestCurve(options);
    if (chosen) {
      const match = results.find((r) => r.status === 'ok' && r.data.routeId === chosen.routeId);
      if (match && match.status === 'ok') return match;
    }
    if (shut !== null) return unavailable<TravelCurve>(registry.roads.id, `${shut || 'The road'} closed. No route to this mountain today.`);
    const firstFailure = results.find((r) => r.status === 'unavailable');
    return (
      firstFailure ??
      unavailable<TravelCurve>(registry.traffic.id, 'No drivable route from this starting point.')
    );
  };

  const primaryRoute = routes.find((route) => route.isPrimary) ?? routes[0];
  const primaryRoadStatus = primaryRoute
    ? (roadStatusByRoute.get(primaryRoute.id) ?? null)
    : null;

  const aroundClosure = (direction: DriveDirection): string | null =>
    primaryRoute && closed[direction] === null && isRouteClosed(primaryRoute, direction) ? closedRoadOf(primaryRoute, routes.indexOf(primaryRoute)) : null;

  const outbound = pickBest(outboundOptions, outboundResults, closed.outbound);
  const inbound = pickBest(inboundOptions, inboundResults, closed.return);
  // The chosen route each way, or the primary one when there is no drive to choose.
  const legInputs = (picked: Availability<TravelCurve>, direction: DriveDirection) => {
    const index = picked.status === 'ok' ? routes.findIndex((route) => route.id === picked.data.routeId) : routes.findIndex((route) => route === primaryRoute);
    return { leg: legs[index]?.[direction] ?? null, stops: stops[index]?.[direction] ?? [] };
  };
  const chosenReading = (picked: Availability<TravelCurve>, direction: 'outbound' | 'return') =>
    picked.status === 'ok' ? readingOf(routes.findIndex((route) => route.id === picked.data.routeId), direction) : null;

  return {
    mountain,
    origin,
    date: context.date,
    horizonDays: context.horizonDays,
    isToday,
    now: context.now,
    weather,
    snowpack,
    operations,
    crowds,
    ticket,
    alerts,
    parking,
    outbound,
    inbound,
    outboundOptions,
    inboundOptions,
    routes,
    closedCorridors,
    primaryRoadStatus,
    corridorTimes,
    readings: { outbound: chosenReading(outbound, 'outbound'), return: chosenReading(inbound, 'return') },
    drive: {
      weather: driveWeather,
      hours,
      alerts: Object.fromEntries(driveAlerts.flatMap(([id, result]) => (result?.status === 'ok' ? [[id, result.data]] : []))),
      legs: { outbound: legInputs(outbound, 'outbound'), return: legInputs(inbound, 'return') },
      closed,
      detour: { outbound: aroundClosure('outbound'), return: aroundClosure('return') },
    },
    usingDemoData: registry.usingDemoData,
  };
}

/** How far a road report speaks for a drive that starts this many minutes after it. */
export const reportWeight = (minutesAhead: number): number =>
  clamp01((ROAD_REPORT.goneMinutes - minutesAhead) / (ROAD_REPORT.goneMinutes - ROAD_REPORT.fullMinutes));
