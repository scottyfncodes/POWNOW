import type { TravelCurve, TravelSample } from '@/domain/conditions';
import { holidayName, isWeekend } from '@/domain/dates';
import type { AccessRoute } from '@/domain/mountain';
import { ROUTE_ESTIMATE_PROVIDER } from '@/domain/plan';
import { type Availability, ok } from '@/domain/provenance';
import { clamp01, minuteRange } from '@/domain/time';
import { CORRIDOR_SEVERITY, corridorFor } from '@/data/corridors';
import { sampleCurve } from '@/lib/curve';
import { OUTBOUND_SHAPE, OUTBOUND_WINDOW, RETURN_SHAPE, RETURN_WINDOW } from '@/providers/demo/traffic';
import type { ProviderContext, TrafficProvider } from '@/providers/types';

/** How hard a day's traffic pushes on each corridor's rush, before the corridor's own severity. */
const DEMAND = { weekday: 0.45, weekend: 1, holiday: 1.1 } as const;
const STEP = 6;

export const ESTIMATE_PROVIDER_ID = ROUTE_ESTIMATE_PROVIDER;

/**
 * Stage one of a live ranking: every mountain's drive from the app's own
 * authored route data, with no network call and no Google content. A
 * route's free-flow time is shaped by the usual ski-traffic rush (out early,
 * back mid-afternoon), weighted by the corridor's own severity and by
 * whether it's a weekday, weekend or holiday. Nothing is simulated: no storm,
 * no incident. Road state comes from the road-condition feed, as before.
 *
 * It ranks every mountain on the same footing; when a rider taps "Check live
 * traffic", the pick and its close rivals get one live Google time each
 * (`engine/liveCheck.ts`), shown beside the estimate. A score built on it says so: the plan's `travelBasis` is "estimate".
 */
export class EstimateTrafficProvider implements TrafficProvider {
  readonly id = ESTIMATE_PROVIDER_ID;

  async getTravelCurve(
    route: AccessRoute,
    direction: 'outbound' | 'return',
    context: ProviderContext,
  ): Promise<Availability<TravelCurve>> {
    const demand = holidayName(context.date) ? DEMAND.holiday : isWeekend(context.date) ? DEMAND.weekend : DEMAND.weekday;
    const severity = CORRIDOR_SEVERITY[route.corridorId] ?? 0.5;
    const shape = direction === 'outbound' ? OUTBOUND_SHAPE : RETURN_SHAPE;
    const window = direction === 'outbound' ? OUTBOUND_WINDOW : RETURN_WINDOW;
    const sampleAt = (departure: number): TravelSample => {
      const rush = clamp01(sampleCurve(shape, departure));
      return {
        departure,
        durationMinutes: Math.round(route.freeFlowMinutes * (1 + rush * severity * demand)),
        congestion: Math.round(clamp01(rush * demand) * 100) / 100,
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
