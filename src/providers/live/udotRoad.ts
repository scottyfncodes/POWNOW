import { corridorFor } from '@/data/corridors';
import type { RoadCondition } from '@/domain/conditions';
import type { RoadStatus } from '@/domain/road';
import { type Availability, ok, unavailable } from '@/domain/provenance';
import { ProviderHttpError } from '@/lib/http';
import type { ProviderContext, RoadConditionProvider } from '@/providers/types';
import { cachedJson } from './fetchCache';

/**
 * UDOT road conditions, via the proxy (`GET /api/udot-road-conditions`).
 *
 * UDOT Traffic's Developer API publishes current conditions per road segment:
 * a road condition ("Dry", "Wet", "Snowy"...), a weather condition and a
 * restriction. Access is by a registered, free Developer API key held on the
 * server (`UDOT_API_KEY`); until one is set the proxy answers 503 and Utah
 * corridors say "not connected yet", exactly as before.
 *
 * What this provider claims, and no more:
 *  - A restriction naming chains, traction devices or four-wheel drive is a
 *    chain or traction requirement.
 *  - A road condition naming snow, ice, slush or frost is a snow-packed
 *    slowdown; one naming wet is wet.
 *  - Anything else is shown in UDOT's own words and moves nothing.
 *  - Closures are not read: a segment's text is not enough to say which part
 *    of a canyon is shut, and taking a mountain off the list on a guess is the
 *    wrong failure. The report says so beside it.
 *  - A segment UDOT has not updated in six hours counts only if it reports
 *    something adverse: an old "Dry" says nothing about this morning.
 *
 * Segments are matched to a corridor by route and by a box around the ski
 * approach. Like CDOT's and Caltrans', this is a right-now fact.
 */
export interface UdotSegment {
  id: number | null;
  roadway: string;
  route: string;
  roadCondition: string | null;
  weatherCondition: string | null;
  restriction: string | null;
  updated: string | null;
  /** [south, north, west, east] of the segment's polyline. */
  bounds: [number, number, number, number];
}

interface UdotResponse {
  segments?: UdotSegment[];
  sourceTimestamp?: string;
}

interface UdotCorridor {
  routes: string[];
  /** [south, north, west, east] around the ski approach. */
  box: [number, number, number, number];
}

export const UDOT_ROUTES: Record<string, UdotCorridor> = {
  'ut210-little-cottonwood': { routes: ['SR-210'], box: [40.53, 40.63, -111.82, -111.6] },
  'ut190-big-cottonwood': { routes: ['SR-190'], box: [40.58, 40.66, -111.8, -111.55] },
  'i80-parleys': { routes: ['I-80', 'SR-224', 'US-40'], box: [40.55, 40.8, -111.82, -111.4] },
  'ut-ogden-valley': { routes: ['SR-39', 'SR-167', 'SR-158', 'SR-226'], box: [41.15, 41.42, -111.95, -111.7] },
  'us189-provo-canyon': { routes: ['US-189', 'SR-92'], box: [40.3, 40.5, -111.7, -111.4] },
  'us89-logan-canyon': { routes: ['US-89', 'US-91'], box: [41.72, 41.99, -111.85, -111.45] },
  'i15-southern-utah': { routes: ['I-15', 'SR-143', 'SR-153'], box: [37.6, 38.4, -113.2, -112.3] },
};

/** A report older than this counts only if it is adverse. */
const STALE_MS = 6 * 60 * 60 * 1000;
const CHAIN_RESTRICTION = /chain|traction|4\s*x\s*4|4wd|awd|four[- ]?wheel|all[- ]?wheel/i;
const SNOW_SURFACE = /snow|ice|icy|slush|frost|packed/i;
const WET_SURFACE = /wet/i;
const RANK: Record<RoadCondition, number> = { clear: 0, wet: 1, 'snow-packed': 2, 'chains-required': 3, closed: 4 };

/** What a segment's own words support, never more. */
export function udotSegmentCondition(segment: UdotSegment): RoadCondition {
  if (segment.restriction && CHAIN_RESTRICTION.test(segment.restriction)) return 'chains-required';
  if (segment.roadCondition && SNOW_SURFACE.test(segment.roadCondition)) return 'snow-packed';
  if (segment.roadCondition && WET_SURFACE.test(segment.roadCondition)) return 'wet';
  return 'clear';
}

const overlaps = (a: [number, number, number, number], b: [number, number, number, number]) =>
  a[0] <= b[1] && a[1] >= b[0] && a[2] <= b[3] && a[3] >= b[2];

export interface UdotRoadOptions {
  apiBaseUrl: string;
  /** Said when the proxy has no UDOT key. */
  notConnected: string;
}

export class UdotRoadProvider implements RoadConditionProvider {
  readonly id = 'udot';

  constructor(private readonly options: UdotRoadOptions) {}

  async getCorridorStatus(corridorId: string, context: ProviderContext): Promise<Availability<RoadStatus>> {
    const corridor = UDOT_ROUTES[corridorId];
    if (!corridor) return unavailable(this.id, `UDOT does not report ${corridorFor(corridorId).name}.`);
    if (context.horizonDays > 0) {
      return unavailable(this.id, 'Road conditions are a right-now fact; UDOT does not report future days here.');
    }

    let payload: UdotResponse;
    let fetchedAt: number;
    try {
      const result = await cachedJson<UdotResponse>(`${this.options.apiBaseUrl}/api/udot-road-conditions`, {
        timeoutMs: 10000,
        ttlMs: 5 * 60 * 1000,
      });
      payload = result.value;
      fetchedAt = result.fetchedAt;
    } catch (error) {
      if (error instanceof ProviderHttpError && error.status === 503) return unavailable(this.id, this.options.notConnected);
      return unavailable(this.id, 'UDOT did not answer just now.');
    }
    if (!Array.isArray(payload.segments)) {
      return unavailable(this.id, 'The UDOT proxy returned a shape this provider does not recognize.');
    }

    const onRoute = payload.segments.filter((segment) => corridor.routes.includes(segment.route) && overlaps(segment.bounds, corridor.box));
    if (onRoute.length === 0) return unavailable(this.id, `UDOT has no report on ${corridorFor(corridorId).name}.`);

    const now = Date.now();
    const counted = onRoute
      .map((segment) => ({ segment, condition: udotSegmentCondition(segment) }))
      .filter(({ segment, condition }) => {
        const age = segment.updated ? now - new Date(segment.updated).getTime() : Infinity;
        return condition !== 'clear' || age <= STALE_MS;
      })
      .filter(({ segment, condition }) => condition !== 'clear' || segment.roadCondition || segment.restriction)
      .sort((a, b) => RANK[b.condition] - RANK[a.condition]);
    const governing = counted[0] ?? null;
    const condition: RoadCondition = governing?.condition ?? 'clear';
    const summary = governing
      ? `${[governing.segment.roadCondition, governing.segment.restriction].filter(Boolean).join(', ')} (${governing.segment.roadway})`
      : null;

    return ok(
      {
        corridorId,
        condition,
        closures: [],
        tractionLawInEffect: condition === 'chains-required',
        sourceTimestamp: governing?.segment.updated ?? payload.sourceTimestamp ?? new Date(fetchedAt).toISOString(),
        source: `UDOT road conditions (${corridorFor(corridorId).name})`,
        agency: 'UDOT',
        reported: governing !== null,
        summary,
        // Closures are not read (see above), so this report can never say a canyon is open.
        scope: 'Road surface and restrictions only. Check UDOT for closures.',
        sourceUrl: 'https://udottraffic.utah.gov/',
        sourceName: 'UDOT Traffic',
      },
      {
        source: 'live',
        observation: 'observed',
        confidence: 'high',
        provider: this.id,
        horizonDays: context.horizonDays,
        fetchedAt: new Date(fetchedAt).toISOString(),
        validUntil: new Date(fetchedAt + 10 * 60 * 1000).toISOString(),
      },
    );
  }
}
