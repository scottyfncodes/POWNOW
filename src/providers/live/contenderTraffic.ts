import { corridorFor } from '@/data/corridors';
import type { TravelCurve, TravelSample } from '@/domain/conditions';
import type { AccessRoute, GeoPoint } from '@/domain/mountain';
import { confidenceForHorizon, ok } from '@/domain/provenance';
import { timeZoneForPoint } from '@/lib/geo';
import { fetchJson } from '@/lib/http';
import type { ContenderCurves, ContenderRequest, ContenderTrafficProvider, ProviderContext } from '@/providers/types';

/** What `/api/contender-curves` answers; see server/index.mjs. */
interface WireCurve {
  samples?: TravelSample[];
  distanceMiles?: number | null;
}
interface ContenderResponse {
  granted?: number;
  curves?: ({ outbound?: WireCurve; return?: WireCurve } | null)[];
  failure?: { error?: string; upstream?: { kind?: string; circuitOpen?: boolean } } | null;
}

export interface LiveContenderOptions {
  apiBaseUrl: string;
}

/** Why some contenders got no live curve, in the rider's words. */
function reasonFor(failure: ContenderResponse['failure'], granted: number, requested: number): string | null {
  const kind = failure?.upstream?.kind;
  if (kind === 'daily_budget_reached') {
    return granted > 0
      ? "Live traffic for the leaders only: today's routing budget is nearly spent."
      : "Live traffic is paused: today's routing budget is spent until midnight Pacific.";
  }
  if (kind === 'quota_exceeded') return 'Live traffic is paused: the routing quota is used up until midnight Pacific.';
  if (kind === 'budget_unverifiable') return "Live traffic is paused: the routing budget can't be checked right now.";
  if (failure) return 'Live traffic is unavailable right now.';
  return granted < requested ? "Live traffic for the leaders only: today's routing budget is nearly spent." : null;
}

/**
 * Stage two of a live ranking: one request for a ranking's best few
 * mountains, answered with live Google curves for as many as the day's
 * budget allows. Nothing is kept once it is answered (Google's terms do not
 * allow caching drive times); two identical requests in flight at once from
 * this page share the one answer.
 */
export class LiveContenderTraffic implements ContenderTrafficProvider {
  readonly id = 'google-routes';
  private readonly inFlight = new Map<string, Promise<ContenderCurves>>();

  constructor(private readonly options: LiveContenderOptions) {}

  async getContenderCurves(origin: GeoPoint, contenders: ContenderRequest[], context: ProviderContext): Promise<ContenderCurves> {
    const body = JSON.stringify({
      origin,
      date: context.date,
      contenders: contenders.map(({ route }) => ({
        destination: route.destinationPoint,
        timeZone: timeZoneForPoint(route.destinationPoint),
      })),
    });
    const pending = this.inFlight.get(body);
    if (pending) return pending;
    const request = this.ask(body, contenders, context).finally(() => this.inFlight.delete(body));
    this.inFlight.set(body, request);
    return request;
  }

  private async ask(body: string, contenders: ContenderRequest[], context: ProviderContext): Promise<ContenderCurves> {
    let payload: ContenderResponse;
    try {
      payload = await fetchJson<ContenderResponse>(`${this.options.apiBaseUrl}/api/contender-curves`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        // A cold budget check plus up to 24 Google calls, 8 at a time.
        timeoutMs: 25000,
      });
    } catch {
      return { granted: 0, curves: [], reason: 'Live traffic is unavailable right now.' };
    }
    const granted = Math.max(0, Math.min(contenders.length, Number(payload.granted) || 0));
    const fetchedAt = new Date();
    const curves = contenders.map(({ route }, i) => {
      const wire = i < granted ? payload.curves?.[i] : null;
      const outbound = wire?.outbound?.samples?.length ? toCurve(route, 'outbound', wire.outbound) : null;
      const inbound = wire?.return?.samples?.length ? toCurve(route, 'return', wire.return) : null;
      if (!outbound || !inbound) return null;
      const provenance = {
        source: 'live' as const,
        observation: 'forecast' as const,
        confidence: confidenceForHorizon(context.horizonDays),
        provider: this.id,
        horizonDays: context.horizonDays,
        fetchedAt: fetchedAt.toISOString(),
        validUntil: new Date(fetchedAt.getTime() + 15 * 60 * 1000).toISOString(),
      };
      return { outbound: ok(outbound, provenance), inbound: ok(inbound, provenance) };
    });
    return { granted, curves, reason: reasonFor(payload.failure, curves.filter(Boolean).length, contenders.length) };
  }
}

function toCurve(route: AccessRoute, direction: 'outbound' | 'return', wire: WireCurve): TravelCurve {
  return {
    routeId: route.id,
    routeLabel: route.label,
    corridorShorthand: corridorFor(route.corridorId).shorthand,
    distanceMiles: typeof wire.distanceMiles === 'number' ? wire.distanceMiles : route.distanceMiles,
    direction,
    samples: wire.samples ?? [],
    // Google reports no surface; the road-condition feed does.
    roadCondition: null,
    incidents: [],
  };
}
