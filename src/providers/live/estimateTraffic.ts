import type { TravelCurve, TravelSample } from '@/domain/conditions';
import type { CorridorProfile } from '@/domain/corridor';
import { isWeekend } from '@/domain/dates';
import type { AccessRoute } from '@/domain/mountain';
import { ROUTE_ESTIMATE_PROVIDER } from '@/domain/plan';
import { type Availability, ok } from '@/domain/provenance';
import { clamp01, minuteRange } from '@/domain/time';
import { trafficDay } from '@/domain/trafficDay';
import { CORRIDOR_PROFILES } from '@/data/corridorProfiles';
import { CORRIDOR_SEVERITY, corridorFor } from '@/data/corridors';
import { congestionFor, corridorLeg, delaysAlong } from '@/engine/corridor';
import { sampleCurve } from '@/lib/curve';
import { OUTBOUND_SHAPE, OUTBOUND_WINDOW, RETURN_SHAPE, RETURN_WINDOW } from '@/providers/demo/traffic';
import type { ProviderContext, TrafficProvider } from '@/providers/types';

/** How hard a day's traffic pushes on a road with no profile of its own, before the corridor's severity. */
const DEMAND = { weekday: 0.45, weekend: 1, holiday: 1.1 } as const;
const STEP = 6;

export const ESTIMATE_PROVIDER_ID = ROUTE_ESTIMATE_PROVIDER;

/**
 * Stage one of a live ranking: every mountain's drive from the app's own
 * authored route data, with no network call and no Google content. Nothing is
 * simulated: no storm, no incident. Road state comes from the road-condition
 * feed, and a measured highway time where an agency publishes one, both
 * applied in `engine/inputs.ts`.
 *
 * A route on a modelled highway (`data/corridorProfiles`) is its free-flow
 * time plus the usual delay at each bottleneck it actually crosses, in the
 * direction it crosses it, at the minute the rider gets there. The rest of
 * the drive, and every route on no modelled highway, keeps the single rush
 * curve: the usual ski rush weighted by the road's own severity.
 *
 * It ranks every mountain on the same footing; when a rider taps "Check live
 * traffic", the pick and its close rivals get one live Google time each
 * (`engine/liveCheck.ts`), shown beside the estimate. A score built on it says so: the plan's `travelBasis` is "estimate".
 */
export class EstimateTrafficProvider implements TrafficProvider {
  readonly id = ESTIMATE_PROVIDER_ID;

  constructor(private readonly profiles: readonly CorridorProfile[] = CORRIDOR_PROFILES) {}

  async getTravelCurve(
    route: AccessRoute,
    direction: 'outbound' | 'return',
    context: ProviderContext,
  ): Promise<Availability<TravelCurve>> {
    const day = trafficDay(context.date);
    const demand = day.kind === 'holiday-quiet' ? DEMAND.weekday : day.holiday ? DEMAND.holiday : isWeekend(context.date) ? DEMAND.weekend : DEMAND.weekday;
    const shape = direction === 'outbound' ? OUTBOUND_SHAPE : RETURN_SHAPE;
    const window = direction === 'outbound' ? OUTBOUND_WINDOW : RETURN_WINDOW;
    const leg = corridorLeg(route, direction, this.profiles);
    // The highway's own rush is in its profile, so the roads either side of it are ordinary local ones,
    // unless they are a ski corridor in their own right (US-40 beyond Empire, US-6 over Loveland Pass).
    const onHighway = leg?.onHighway ?? 0;
    const ownSeverity = CORRIDOR_SEVERITY[route.corridorId] ?? 0.5;
    const isHighwayItself = leg !== null && corridorFor(route.corridorId).shorthand === leg.profile.highway;
    const severity = isHighwayItself ? CORRIDOR_SEVERITY['local']! : ownSeverity;

    const sampleAt = (departure: number): TravelSample => {
      const rush = clamp01(sampleCurve(shape, departure)) * demand;
      const offHighway = (route.freeFlowMinutes - onHighway) * rush * severity;
      const atBottlenecks = leg ? delaysAlong(leg, context.date, departure).reduce((total, delay) => total + delay.minutes, 0) : 0;
      return {
        departure,
        durationMinutes: Math.round(route.freeFlowMinutes + offHighway + atBottlenecks),
        congestion: leg ? congestionFor(offHighway + atBottlenecks, route.freeFlowMinutes) : Math.round(clamp01(rush) * 100) / 100,
      };
    };
    // Today, a departure already behind us is no option: like the live curve, start at "now".
    const today = context.horizonDays === 0;
    const grid = minuteRange(window.start, window.end, STEP);
    const ahead = today ? grid.filter((departure) => departure > context.now) : grid;
    const truncated = ahead.length < grid.length;
    const samples = [...(truncated ? [sampleAt(context.now)] : []), ...ahead.map(sampleAt)];
    return ok(
      {
        routeId: route.id,
        routeLabel: route.label,
        corridorShorthand: corridorFor(route.corridorId).shorthand,
        distanceMiles: route.distanceMiles,
        direction,
        samples,
        roadCondition: null,
        incidents: [],
        truncatedToNow: truncated,
      },
      {
        source: 'estimate',
        observation: 'projected',
        confidence: 'low',
        provider: ESTIMATE_PROVIDER_ID,
        horizonDays: context.horizonDays,
        attribution: 'Estimated from the route and typical ski traffic, not live traffic.',
      },
    );
  }
}
