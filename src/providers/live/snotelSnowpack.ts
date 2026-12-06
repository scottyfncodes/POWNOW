import { type SnotelStation, snotelReportUrl, snotelStationFor, stationNameMatches } from '@/data/snotelStations';
import type { Mountain } from '@/domain/mountain';
import { type Availability, ok, unavailable } from '@/domain/provenance';
import type { SnowpackObservation } from '@/domain/snowpack';
import { haversineMiles } from '@/lib/geo';
import type { ProviderContext, SnowpackProvider } from '@/providers/types';
import { cachedJson } from './fetchCache';

/** What the proxy's `/api/snotel` hands back (see `server/index.mjs`). */
interface SnotelProxyResponse {
  stationId?: string;
  stationName?: string | null;
  elevationFt?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  series?: { date?: string; snowDepthIn?: number | null; sweIn?: number | null }[];
  sourceTimestamp?: string;
  /** True when NRCS didn't answer for this station just now: a remembered or stored reading. */
  stale?: boolean;
}

export interface SnotelSnowpackOptions {
  /** The proxy's base URL: one shared, cached copy per station set, with stored readings when NRCS is down. */
  apiBaseUrl: string;
}

/**
 * Measured snowpack from the NRCS SNOTEL network, via the proxy.
 *
 * The reading is a real sensor at a real place a few miles from the ski
 * area; the record carries the station's name, elevation and distance so it
 * is never presented as the resort's own snow stake. Depth changes over the
 * last five days are summed as a *floor* on new snow — a snowpack settles
 * as it ages, so the sum of positive daily depth changes always undercounts
 * what fell. That is stated on the record, not hidden in this comment.
 *
 * Two independent fail-safes guard the honesty of what's shown:
 *  - the station id must resolve, per NRCS's own metadata, to the name this
 *    project expects for it (`data/snotelStations.ts`); a mismatch reports
 *    unavailable with the actual name in the reason, so a wrong id is found
 *    the first time it's tried rather than shown as this mountain's depth;
 *  - the most recent reading must be recent. A SNOTEL site can go quiet for
 *    days (buried antenna, dead battery); a reading older than three days
 *    is unavailable, not "current".
 *
 * When NRCS is down the proxy serves the last reading POW NOW saved, marked
 * stale. That reading keeps its own observation date and the time NRCS gave
 * it out, is marked stale in its provenance and on the record, and is reused
 * here for only a couple of minutes, so the page picks up NRCS's own answer
 * soon after it comes back.
 */
export class SnotelSnowpackProvider implements SnowpackProvider {
  readonly id = 'snotel';

  constructor(private readonly options: SnotelSnowpackOptions) {}

  async getSnowpack(mountain: Mountain, context: ProviderContext): Promise<Availability<SnowpackObservation>> {
    const station = snotelStationFor(mountain.id);
    if (!station) return unavailable(this.id, `No SNOTEL station recorded for ${mountain.name}.`);

    const url = `${this.options.apiBaseUrl}/api/snotel?station=${encodeURIComponent(station.triplet)}&days=8`;

    let payload: SnotelProxyResponse;
    let fetchedAt: number;
    try {
      const result = await cachedJson<SnotelProxyResponse>(url, {
        timeoutMs: 12000,
        ttlMs: CACHE_TTL_MS,
        ttlFor: (value) => (value.stale ? STALE_CACHE_TTL_MS : undefined),
      });
      payload = result.value;
      fetchedAt = result.fetchedAt;
    } catch (error) {
      return unavailable(this.id, error instanceof Error ? error.message : 'SNOTEL request failed.');
    }

    return this.fromPayload(mountain, station, payload, fetchedAt, context);
  }

  /**
   * Every mapped mountain's station in one proxy call (`/api/snotel?stations=`),
   * each reading held to the same checks as a single one: the station must be
   * the one this project expects, and its latest reading must be recent.
   * Mountains with no station are left out; a failed batch makes every one
   * of them unavailable, never zero.
   */
  async getSnowpacks(
    mountains: Mountain[],
    context: ProviderContext,
  ): Promise<Record<string, Availability<SnowpackObservation>>> {
    const mapped = mountains.flatMap((mountain) => {
      const station = snotelStationFor(mountain.id);
      return station ? [{ mountain, station }] : [];
    });
    if (mapped.length === 0) return {};
    const triplets = [...new Set(mapped.map(({ station }) => station.triplet))].sort();
    const out: Record<string, Availability<SnowpackObservation>> = {};

    await Promise.all(
      chunk(triplets, SNOTEL_BATCH_MAX).map(async (batch) => {
        const url = `${this.options.apiBaseUrl}/api/snotel?stations=${batch.map(encodeURIComponent).join(',')}&days=8`;
        const inBatch = mapped.filter(({ station }) => batch.includes(station.triplet));
        try {
          const { value, fetchedAt } = await cachedJson<{ readings?: Record<string, SnotelProxyResponse | null>; stale?: boolean }>(url, {
            timeoutMs: 15000,
            ttlMs: CACHE_TTL_MS,
            ttlFor: (answer) => (answer.stale ? STALE_CACHE_TTL_MS : undefined),
          });
          for (const { mountain, station } of inBatch) {
            const payload = value.readings?.[station.triplet];
            out[mountain.id] = payload
              ? this.fromPayload(mountain, station, payload, fetchedAt, context)
              : unavailable(this.id, `SNOTEL sent no reading for ${station.expectedName}.`);
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'SNOTEL request failed.';
          for (const { mountain } of inBatch) out[mountain.id] = unavailable(this.id, reason);
        }
      }),
    );
    return out;
  }

  private fromPayload(
    mountain: Mountain,
    station: SnotelStation,
    payload: SnotelProxyResponse,
    fetchedAt: number,
    context: ProviderContext,
  ): Availability<SnowpackObservation> {
    if (payload.stationName && !stationNameMatches(station.expectedName, payload.stationName)) {
      return unavailable(
        this.id,
        `Station ${station.triplet} resolved to "${payload.stationName}", not "${station.expectedName}", so it's not shown until the registry is corrected.`,
      );
    }

    const series = (payload.series ?? [])
      .filter((point): point is { date: string; snowDepthIn: number | null; sweIn: number | null } =>
        typeof point?.date === 'string',
      )
      .map((point) => ({
        date: point.date,
        snowDepthIn: typeof point.snowDepthIn === 'number' ? point.snowDepthIn : null,
        sweIn: typeof point.sweIn === 'number' ? point.sweIn : null,
      }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));

    const latest = [...series].reverse().find((point) => point.snowDepthIn !== null || point.sweIn !== null);
    if (!latest) return unavailable(this.id, 'SNOTEL returned no usable depth or water-equivalent readings.');

    // A reading from days ago is history, not the current snowpack.
    if (daysBetweenKeys(latest.date, context.today) > 3) {
      return unavailable(this.id, `The nearest SNOTEL site last reported on ${latest.date}, too old to call current.`);
    }

    const depth = latest.snowDepthIn;
    const swe = latest.sweIn;
    const previous = series.filter((point) => point.date < latest.date && point.snowDepthIn !== null);
    const yesterday = previous[previous.length - 1];
    const depthChange24hIn =
      depth !== null && yesterday?.snowDepthIn != null ? round1(depth - yesterday.snowDepthIn) : null;

    const window = series.filter((point) => point.snowDepthIn !== null).slice(-6); // 5 deltas
    let newSnow5dIn: number | null = null;
    if (window.length >= 2) {
      newSnow5dIn = 0;
      for (let i = 1; i < window.length; i += 1) {
        const delta = (window[i]!.snowDepthIn as number) - (window[i - 1]!.snowDepthIn as number);
        if (delta > 0) newSnow5dIn += delta;
      }
      newSnow5dIn = round1(newSnow5dIn);
    }

    // When NRCS answered the proxy, if earlier than this browser's fetch: a CDN or last-good copy keeps its real age.
    const sourceMs = typeof payload.sourceTimestamp === 'string' ? Date.parse(payload.sourceTimestamp) : Number.NaN;
    const answeredAt = Number.isFinite(sourceMs) ? Math.min(fetchedAt, sourceMs) : fetchedAt;

    const stale = payload.stale === true;

    const stationPoint =
      typeof payload.latitude === 'number' && typeof payload.longitude === 'number'
        ? { lat: payload.latitude, lon: payload.longitude }
        : station.coordinates;

    return ok(
      {
        stationId: station.triplet,
        stationName: payload.stationName ?? station.expectedName,
        stationElevationFt: typeof payload.elevationFt === 'number' ? Math.round(payload.elevationFt) : station.elevationFt,
        distanceMiles: round1(haversineMiles(mountain.coordinates, stationPoint)),
        snowDepthIn: depth,
        sweIn: swe,
        packDensity: depth !== null && swe !== null && depth > 0 ? round2(swe / depth) : null,
        depthChange24hIn,
        newSnow5dIn,
        observedOn: latest.date,
        stale,
        sourceUrl: snotelReportUrl(station.triplet),
      },
      {
        source: 'live',
        observation: 'observed',
        confidence: stale ? 'medium' : 'high',
        provider: this.id,
        horizonDays: context.horizonDays,
        fetchedAt: new Date(answeredAt).toISOString(),
        // SNOTEL posts hourly; the daily value this reads settles once a day. A saved reading is past its
        // window from the start, so every badge built on it reads stale.
        validUntil: new Date(stale ? answeredAt : answeredAt + 3 * 60 * 60 * 1000).toISOString(),
        attribution: stale
          ? `NRCS SNOTEL station, last reading saved while NRCS isn't answering. Not the resort's own snow stake.`
          : `NRCS SNOTEL station, not the resort's own snow stake.`,
      },
    );
  }
}

function daysBetweenKeys(from: string, to: string): number {
  const a = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)));
  const b = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  return Math.round((b - a) / 86_400_000);
}

/** A live answer is reused for half an hour; a saved one for two minutes, so recovery shows up quickly. */
const CACHE_TTL_MS = 30 * 60 * 1000;
const STALE_CACHE_TTL_MS = 2 * 60 * 1000;

/** Matches the proxy's own cap (`SNOTEL_BATCH_MAX` in server/index.mjs). */
const SNOTEL_BATCH_MAX = 60;

const chunk = <T,>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;
