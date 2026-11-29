import { corridorFor } from '@/data/corridors';
import type { TravelCurve, TravelSample } from '@/domain/conditions';
import type { AccessRoute, GeoPoint } from '@/domain/mountain';
import { confidenceForHorizon, ok } from '@/domain/provenance';
import { timeZoneForPoint } from '@/lib/geo';
import type { ContenderCurves, ContenderRequest, ContenderTrafficProvider, ProviderContext } from '@/providers/types';
import { describeBatchFailure } from './googleRoutesTraffic';

/** What `/api/contender-curves` answers; see server/index.mjs. */
interface WireCurve {
  samples?: TravelSample[];
  distanceMiles?: number | null;
  truncatedToNow?: boolean;
}
interface ContenderResponse {
  curves?: { outbound?: WireCurve; return?: WireCurve }[];
  upstream?: { kind?: string };
}

export interface LiveContenderOptions {
  apiBaseUrl: string;
}

/** A cold budget check plus the contenders' calls; the proxy's own deadline is 25 s. */
const TIMEOUT_MS = 28_000;

/**
 * Stage two of a live ranking: one request for a ranking's best few
 * mountains, answered with live Google curves for all of them or none (the
 * proxy buys the request whole from the day's budget). Nothing is kept once
 * answered: Google's terms do not allow caching drive times. Two identical
 * requests in flight at once share one answer.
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
    const none = (reason: string): ContenderCurves => ({ granted: 0, curves: [], reason });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${this.options.apiBaseUrl}/api/contender-curves`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      });
    } catch {
      return none(describeBatchFailure(null, null));
    } finally {
      clearTimeout(timer);
    }
    let payload: ContenderResponse | null = null;
    try {
      payload = (await response.json()) as ContenderResponse;
    } catch {
      // Unreadable: described from the status alone.
    }
    const wire = payload?.curves;
    if (!response.ok || !Array.isArray(wire) || wire.length !== contenders.length) {
      return none(describeBatchFailure(response.status, payload ? { upstream: payload.upstream } : null));
    }
    const fetchedAt = new Date().toISOString();
    const provenance = {
      source: 'live' as const,
      observation: 'forecast' as const,
      confidence: confidenceForHorizon(context.horizonDays),
      provider: this.id,
      horizonDays: context.horizonDays,
      fetchedAt,
    };
    const curves = contenders.map(({ route }, i) => {
      const out = wire[i]?.outbound;
      const back = wire[i]?.return;
      if (!out?.samples?.length || !back?.samples?.length) return null;
      return { outbound: ok(toCurve(route, 'outbound', out), provenance), inbound: ok(toCurve(route, 'return', back), provenance) };
    });
    if (curves.some((curve) => curve === null)) return none(describeBatchFailure(502, null));
    return { granted: contenders.length, curves, reason: null };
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
    truncatedToNow: wire.truncatedToNow === true,
  };
}
