import { CORRIDOR_PROFILES } from '@/data/corridorProfiles';
import { corridorFor } from '@/data/corridors';
import type { WeatherAlert } from '@/domain/alerts';
import type { CorridorProfile, CorridorReading, CorridorSegment } from '@/domain/corridor';
import type { CrowdCurve, MountainWeather, OperationsReport, TravelCurve } from '@/domain/conditions';
import type { DateKey } from '@/domain/dates';
import { daysBetween } from '@/domain/dates';
import { type AccessRoute, type Mountain, type Origin } from '@/domain/mountain';
import type { ParkingInfo } from '@/domain/parking';
import type { TicketPrice } from '@/domain/pricing';
import { type Availability, unavailable } from '@/domain/provenance';
import { isImpassable, ROAD_DELAY_FACTOR, type RoadStatus } from '@/domain/road';
import { ROUTE_ESTIMATE_PROVIDER } from '@/domain/plan';
import type { SnowpackObservation } from '@/domain/snowpack';
import type { MinuteOfDay } from '@/domain/time';
import type { ProviderContext, ProviderRegistry } from '@/providers/types';
import { corridorLeg, readingFor, stretchOf, withReading } from './corridor';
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
  usingDemoData: boolean;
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

  const [weather, snowpack, operations, crowds, ticket, alerts, parking, corridorTimes, roadStatusResults, rawOutbound, rawInbound] =
    await Promise.all([
      attempt(registry.weather.id, () => registry.weather.getMountainWeather(mountain, context)),
      attempt(registry.snowpack.id, () => registry.snowpack.getSnowpack(mountain, context)),
      attempt(registry.mountain.id, () => registry.mountain.getOperations(mountain, context)),
      attempt(registry.mountain.id, () => registry.mountain.getCrowdForecast(mountain, context)),
      attempt(registry.pricing.id, () => registry.pricing.getTicketPrice(mountain, context)),
      attempt(registry.alerts.id, () => registry.alerts.getAlerts(mountain, context)),
      attempt(registry.parking.id, () => registry.parking.getParkingInfo(mountain, context)),
      asksCorridor ? attempt(registry.corridorTimes.id, () => registry.corridorTimes.getSegments(context)) : null,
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

  /*
   * A route estimate knows the usual rush but not today's roads. Where the road-condition feed reports
   * the corridor, the estimate takes the route's own storm penalty, scaled by how bad the roads are
   * (ROAD_DELAY_FACTOR, the same table the demo traffic model uses): nothing on clear pavement, all of it
   * on snow-packed roads. No report, no adjustment. Live traffic curves are never touched.
   */
  const withRoads = (result: Availability<TravelCurve>, route: AccessRoute): Availability<TravelCurve> => {
    if (result.status !== 'ok' || result.provenance.provider !== ROUTE_ESTIMATE_PROVIDER) return result;
    const status = roadStatusByRoute.get(route.id);
    if (status?.status !== 'ok') return result;
    const delay = route.stormPenaltyMinutes * ROAD_DELAY_FACTOR[status.data.condition] * route.weatherSensitivity;
    if (delay <= 0 || route.freeFlowMinutes <= 0) return result;
    const scale = (route.freeFlowMinutes + delay) / route.freeFlowMinutes;
    return {
      ...result,
      data: {
        ...result.data,
        roadCondition: status.data.condition,
        samples: result.data.samples.map((sample) => ({ ...sample, durationMinutes: Math.round(sample.durationMinutes * scale) })),
      },
    };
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
  const outboundResults = rawOutbound.map((result, i) => measured(withRoads(result, routes[i]!), i, 'outbound'));
  const inboundResults = rawInbound.map((result, i) => measured(withRoads(result, routes[i]!), i, 'return'));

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
  const isRouteClosed = (route: AccessRoute): boolean => {
    const status = roadStatusByRoute.get(route.id);
    return status?.status === 'ok' && isImpassable(status.data);
  };

  // Named by the road that is shut: Winter Park's corridor is Berthoud Pass, and an I-70 closure is not on it.
  const closedRoadOf = (route: AccessRoute, index: number): string => {
    const status = roadStatusByRoute.get(route.id);
    const shut = status?.status === 'ok' ? status.data.closures.map((closure) => closure.road) : [];
    const highway = legs[index]!.outbound?.profile.highway;
    return highway && shut.length > 0 && shut.every((road) => road === highway) ? highway : corridorFor(route.corridorId).name;
  };
  const closedCorridors = [
    ...new Set(routes.flatMap((route, index) => (isRouteClosed(route) ? [closedRoadOf(route, index)] : []))),
  ];

  const dropClosed = <T extends { routeId: string }>(
    items: T[],
    matchRoute: (item: T) => AccessRoute | undefined,
  ): T[] => items.filter((item) => !isRouteClosed(matchRoute(item) as AccessRoute));

  const routeById = new Map(routes.map((route) => [route.id, route]));
  const findRoute = (routeId: string) => routeById.get(routeId);

  const outboundOptions = dropClosed(
    outboundResults.flatMap((r) => (r.status === 'ok' ? [r.data] : [])),
    (curve) => findRoute(curve.routeId),
  );
  const inboundOptions = dropClosed(
    inboundResults.flatMap((r) => (r.status === 'ok' ? [r.data] : [])),
    (curve) => findRoute(curve.routeId),
  );

  const pickBest = (
    options: TravelCurve[],
    results: Availability<TravelCurve>[],
  ): Availability<TravelCurve> => {
    const chosen = bestCurve(options);
    if (chosen) {
      const match = results.find((r) => r.status === 'ok' && r.data.routeId === chosen.routeId);
      if (match && match.status === 'ok') return match;
    }
    if (routes.length > 0 && routes.every(isRouteClosed)) {
      return unavailable<TravelCurve>(
        registry.roads.id,
        `${closedCorridors.join(', ') || 'The road'} closed. No route to this mountain today.`,
      );
    }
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

  const outbound = pickBest(outboundOptions, outboundResults);
  const inbound = pickBest(inboundOptions, inboundResults);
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
    usingDemoData: registry.usingDemoData,
  };
}
