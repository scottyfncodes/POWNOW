import type { TravelCurve } from '@/domain/conditions';
import type { AccessRoute } from '@/domain/mountain';
import {
  type Availability,
  confidenceForHorizon,
  observationForHorizon,
  ok,
  unavailable,
} from '@/domain/provenance';
import type { DateKey } from '@/domain/dates';
import type { ProviderContext, TrafficProvider } from '@/providers/types';
import { timeZoneForPoint } from '@/lib/geo';

/**
 * Production traffic via Google Routes, from the browser's side of the fence.
 *
 * This client never calls Google and never sees an API key: it calls the
 * same-origin proxy (`server/index.mjs`), which holds the key and the day's
 * call budget.
 *
 * One ranking is one request. The engine asks for every mountain's curves at
 * once (`engine/inputs.ts`); this provider gathers every curve asked for in
 * the same turn of the event loop, for the same day, into one
 * `POST /api/travel-curves`. The proxy buys that whole ranking from the
 * budget or none of it, so either every mountain gets live drive times or
 * none does: a ranking never weighs a mountain with live traffic against one
 * without.
 *
 * Nothing Google returns is kept. Google's terms (Maps Platform ToS
 * 3.2.3(b), Routes API Service Specific Terms 20.3) allow caching latitude
 * and longitude only, so each ranking's drive times were asked for by that
 * ranking. Only an identical request already in flight is shared.
 */
export interface LiveTrafficOptions {
  /** e.g. "https://pownow-server.example.com". Empty string = same origin. */
  apiBaseUrl: string;
  /** How long to gather curve requests before sending them as one ranking. */
  gatherMs?: number;
}

interface LiveCurvePayload {
  samples?: { departure: number; durationMinutes: number; congestion: number }[];
  truncatedToNow?: boolean;
  distanceMiles?: number | null;
}

interface BatchAnswer {
  curves?: LiveCurvePayload[];
  error?: string;
  upstream?: { kind?: string; circuitOpen?: boolean };
}

/** One curve's answer from its ranking's batch: the payload, or why there is none. */
type CurveAnswer = { payload: LiveCurvePayload; fetchedAtMs: number } | { reason: string };

interface PendingCurve {
  route: AccessRoute;
  direction: 'outbound' | 'return';
  resolve: (answer: CurveAnswer) => void;
}

/** Every curve can take this long in all: the proxy's own deadline is 25 s. */
const BATCH_TIMEOUT_MS = 28_000;

/** What a rider is told when a ranking came back without live traffic. Never Google's own text. */
export const TRAFFIC_NOTES = {
  paused: 'Live traffic is paused for today to stay inside the daily routing limit.',
  unverifiable: "Live traffic is paused: the routing limit can't be checked right now.",
  slow: 'The traffic service took too long to answer.',
  busy: 'Too many traffic requests right now. Try again in a minute.',
  down: "The traffic service couldn't time these drives right now.",
} as const;
export const TRAFFIC_PAUSED_REASON = TRAFFIC_NOTES.paused;

export function describeBatchFailure(status: number | null, answer: BatchAnswer | null): string {
  const kind = answer?.upstream?.kind;
  if (kind === 'daily_budget_reached' || kind === 'quota_exceeded') return TRAFFIC_NOTES.paused;
  if (kind === 'budget_unverifiable') return TRAFFIC_NOTES.unverifiable;
  if (status === null) return TRAFFIC_NOTES.slow;
  if (status === 429) return TRAFFIC_NOTES.busy;
  return TRAFFIC_NOTES.down;
}

export class LiveTrafficProvider implements TrafficProvider {
  readonly id = 'google-routes';

  /** Curve requests waiting to go out, one list per day. */
  private readonly pending = new Map<DateKey, PendingCurve[]>();
  /** An identical ranking already in flight is shared, never repeated. */
  private readonly inFlight = new Map<string, Promise<CurveAnswer[]>>();

  constructor(private readonly options: LiveTrafficOptions) {}

  async getTravelCurve(
    route: AccessRoute,
    direction: 'outbound' | 'return',
    context: ProviderContext,
  ): Promise<Availability<TravelCurve>> {
    const answer = await this.enqueue(route, direction, context.date);
    if ('reason' in answer) return unavailable(this.id, answer.reason);

    const { payload, fetchedAtMs } = answer;
    if (!Array.isArray(payload.samples) || payload.samples.length === 0) {
      return unavailable(this.id, 'Traffic service returned no departure samples.');
    }
    return ok(
      {
        routeId: route.id,
        routeLabel: route.label,
        corridorShorthand: '',
        distanceMiles: typeof payload.distanceMiles === 'number' ? payload.distanceMiles : route.distanceMiles,
        direction,
        samples: payload.samples,
        // Google reports travel time, not surface state: the surface read comes from CDOT (`engine/inputs.ts`).
        roadCondition: null,
        incidents: [],
        truncatedToNow: payload.truncatedToNow === true,
      },
      {
        source: 'live',
        observation: observationForHorizon(context.horizonDays),
        confidence: confidenceForHorizon(context.horizonDays),
        provider: this.id,
        horizonDays: context.horizonDays,
        fetchedAt: new Date(fetchedAtMs).toISOString(),
      },
    );
  }

  private enqueue(route: AccessRoute, direction: 'outbound' | 'return', date: DateKey): Promise<CurveAnswer> {
    return new Promise((resolve) => {
      const list = this.pending.get(date);
      if (list) {
        list.push({ route, direction, resolve });
        return;
      }
      this.pending.set(date, [{ route, direction, resolve }]);
      setTimeout(() => void this.flush(date), this.options.gatherMs ?? 0);
    });
  }

  private async flush(date: DateKey): Promise<void> {
    const batch = this.pending.get(date) ?? [];
    this.pending.delete(date);
    if (batch.length === 0) return;
    const body = JSON.stringify({
      date,
      routes: batch.map(({ route, direction }) => ({
        origin: route.originPoint,
        destination: route.destinationPoint,
        direction,
        // The engine's clock is the mountain's own wall clock: Pacific for California, Mountain elsewhere.
        timeZone: timeZoneForPoint(route.destinationPoint),
      })),
    });
    let request = this.inFlight.get(body);
    if (!request) {
      request = this.send(body, batch.length).finally(() => this.inFlight.delete(body));
      this.inFlight.set(body, request);
    }
    const answers = await request;
    batch.forEach((item, i) => item.resolve(answers[i]!));
  }

  private async send(body: string, count: number): Promise<CurveAnswer[]> {
    const all = (reason: string): CurveAnswer[] => Array.from({ length: count }, () => ({ reason }));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BATCH_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${this.options.apiBaseUrl}/api/travel-curves`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      });
    } catch {
      return all(describeBatchFailure(null, null));
    } finally {
      clearTimeout(timer);
    }
    let answer: BatchAnswer | null = null;
    try {
      answer = (await response.json()) as BatchAnswer;
    } catch {
      // Unreadable: described from the status alone.
    }
    const curves = answer?.curves;
    if (!response.ok || !Array.isArray(curves) || curves.length !== count) {
      return all(describeBatchFailure(response.status, answer));
    }
    const fetchedAtMs = Date.now();
    return curves.map((payload) => ({ payload, fetchedAtMs }));
  }
}
