import { corridorFor } from '@/data/corridors';
import type { RoadCondition } from '@/domain/conditions';
import type { RoadStatus } from '@/domain/road';
import { type Availability, ok, unavailable } from '@/domain/provenance';
import type { ProviderContext, RoadConditionProvider } from '@/providers/types';
import { cachedJson } from './fetchCache';

/**
 * Caltrans chain controls, via the proxy (`GET /api/chain-controls`).
 *
 * Caltrans publishes the status of every chain-control point on the State
 * Highway Network (CWWP2). Its documentation says the files "are available for
 * integration into your application" and "There is no charge for the use of
 * this data", under the Caltrans Conditions of Use, which place its own
 * content in the public domain unless otherwise indicated.
 *
 * What it reports, and what this provider claims from it:
 *  - R-1, R-2, R-3: chains or traction devices required for passenger
 *    vehicles (with the exceptions Caltrans states). Chain law.
 *  - ESC, VM, HT: escorts, metering, traffic held for weather. Treated as a
 *    weather slowdown (snow-packed) and shown in Caltrans' own words.
 *  - R-1 MODIFIED, TH, TS, TTA, TTS, TTSD: trucks only. Nothing for a car.
 *  - R-0: "No chain controls are in effect at this time." That is all it
 *    says: not that the road is clear, dry or safe.
 *  - ROAD CLOSED: not used. In winter these are seasonal pass gates (SR-4 at
 *    Ebbetts, SR-108 at Sonora) that close the road *beyond* the ski area,
 *    and the feed does not say which side of the point is closed; reading one
 *    as a closure would wrongly take Bear Valley or Dodge Ridge off the list.
 *
 * Chain controls are matched to a corridor by route and by a box around the
 * ski approach (checked against the live points). Like CDOT's, this is a
 * right-now fact: a planned future day reports unavailable.
 */
export interface ChainControlPoint {
  route: string;
  name: string | null;
  district: number | null;
  lat: number;
  lon: number;
  status: string;
  description: string | null;
  updated: string | null;
}

interface ChainControlsResponse {
  points?: ChainControlPoint[];
  districts?: { ok?: number[]; failed?: number[] };
  sourceTimestamp?: string;
}

interface CaltransCorridor {
  routes: string[];
  /** [south, north, west, east] around the ski approach. */
  box: [number, number, number, number];
  /** The Caltrans districts whose files cover it: if any failed, the corridor can't be read. */
  districts: number[];
}

export const CALTRANS_ROUTES: Record<string, CaltransCorridor> = {
  'i80-donner': { routes: ['I-80'], box: [39.2, 39.45, -120.75, -120.0], districts: [3] },
  'us50-echo': { routes: ['US-50'], box: [38.7, 38.95, -120.4, -119.95], districts: [3] },
  'ca88-carson': { routes: ['SR-88'], box: [38.5, 38.8, -120.3, -119.8], districts: [10] },
  'tahoe-basin': { routes: ['SR-89', 'SR-267', 'SR-28'], box: [38.75, 39.45, -120.3, -119.9], districts: [3, 10] },
  'us395-eastern-sierra': { routes: ['US-395', 'SR-203', 'SR-158'], box: [37.3, 37.95, -119.3, -118.3], districts: [9] },
  'ca4-ebbetts': { routes: ['SR-4'], box: [38.3, 38.6, -120.2, -119.75], districts: [10] },
  'ca108-sonora': { routes: ['SR-108'], box: [38.1, 38.4, -120.2, -119.8], districts: [10] },
  'ca168-huntington': { routes: ['SR-168'], box: [37.0, 37.3, -119.4, -119.1], districts: [6] },
  'ca41-yosemite': { routes: ['SR-41'], box: [37.35, 37.75, -119.8, -119.55], districts: [6, 10] },
  'big-bear': { routes: ['SR-18', 'SR-330', 'SR-38'], box: [34.1, 34.35, -117.3, -116.8], districts: [8] },
  'ca2-wrightwood': { routes: ['SR-2', 'SR-138'], box: [34.25, 34.45, -117.8, -117.5], districts: [7, 8] },
  'i5-shasta': { routes: ['I-5', 'SR-89'], box: [41.15, 41.45, -122.45, -122.05], districts: [2] },
};

/** Passenger-vehicle chain law, worst last. */
const CHAIN_RANK: Record<string, number> = { 'R-1': 1, 'R-2': 2, 'R-3': 3 };
/** Escort, metering, all traffic held: weather slowdowns that are not a chain requirement. */
const WEATHER_CONTROLS = new Set(['ESC', 'VM', 'HT']);

export interface CaltransRoadOptions {
  apiBaseUrl: string;
}

export class CaltransRoadProvider implements RoadConditionProvider {
  readonly id = 'caltrans';

  constructor(private readonly options: CaltransRoadOptions) {}

  async getCorridorStatus(corridorId: string, context: ProviderContext): Promise<Availability<RoadStatus>> {
    const corridor = CALTRANS_ROUTES[corridorId];
    if (!corridor) return unavailable(this.id, `Caltrans does not report ${corridorFor(corridorId).name}.`);
    if (context.horizonDays > 0) {
      return unavailable(this.id, 'Chain controls are a right-now fact; Caltrans does not report future days.');
    }

    let payload: ChainControlsResponse;
    let fetchedAt: number;
    try {
      const result = await cachedJson<ChainControlsResponse>(`${this.options.apiBaseUrl}/api/chain-controls`, {
        timeoutMs: 10000,
        ttlMs: 5 * 60 * 1000,
      });
      payload = result.value;
      fetchedAt = result.fetchedAt;
    } catch (error) {
      return unavailable(this.id, error instanceof Error ? error.message : 'Caltrans request failed.');
    }
    if (!Array.isArray(payload.points)) {
      return unavailable(this.id, 'The chain-controls proxy returned a shape this provider does not recognize.');
    }
    const failed = payload.districts?.failed ?? [];
    if (corridor.districts.some((district) => failed.includes(district))) {
      return unavailable(this.id, 'Caltrans did not answer for this part of the state just now.');
    }

    const [south, north, west, east] = corridor.box;
    const onRoute = payload.points.filter(
      (point) => corridor.routes.includes(point.route) && point.lat >= south && point.lat <= north && point.lon >= west && point.lon <= east,
    );
    if (onRoute.length === 0) return unavailable(this.id, `Caltrans has no chain-control point on ${corridorFor(corridorId).name}.`);

    const chains = onRoute.filter((point) => CHAIN_RANK[point.status] !== undefined).sort((a, b) => CHAIN_RANK[b.status]! - CHAIN_RANK[a.status]!);
    const weather = onRoute.filter((point) => WEATHER_CONTROLS.has(point.status));
    const governing = chains[0] ?? weather[0] ?? null;
    const condition: RoadCondition = chains.length > 0 ? 'chains-required' : weather.length > 0 ? 'snow-packed' : 'clear';
    const where = governing?.name ? ` (${governing.route}, ${governing.name})` : governing ? ` (${governing.route})` : '';
    const summary = governing
      ? `${(governing.description ?? governing.status).replace(/\.$/, '')}${where}`
      : 'No chain controls are in effect at this time';
    const updated = (governing ?? onRoute[0])?.updated ?? payload.sourceTimestamp ?? new Date(fetchedAt).toISOString();

    return ok(
      {
        corridorId,
        condition,
        closures: [],
        tractionLawInEffect: chains.length > 0,
        sourceTimestamp: updated,
        source: `Caltrans chain controls (${corridorFor(corridorId).name})`,
        agency: 'Caltrans',
        reported: true,
        summary,
        // ROAD CLOSED points are not read (see above), so this report can never say a road is open.
        scope: 'Chain controls only. Closures are not included.',
        sourceUrl: 'https://quickmap.dot.ca.gov/',
        sourceName: 'Caltrans QuickMap',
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
