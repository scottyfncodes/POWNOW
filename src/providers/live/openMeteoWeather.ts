import type {
  DailySnowfall,
  ElevationConditions,
  HourlyWeather,
  MountainWeather,
  RecentSnow,
  SnowHistory,
} from '@/domain/conditions';
import type { DriveWeatherPoint } from '@/domain/corridor';
import { addDays, type DateKey } from '@/domain/dates';
import type { DriveHour, DriveWeather } from '@/domain/driveWeather';
import type { Mountain } from '@/domain/mountain';
import {
  type Availability,
  confidenceForHorizon,
  observationForHorizon,
  ok,
  unavailable,
} from '@/domain/provenance';
import { at, clamp01, HOUR, minuteRange, type MinuteOfDay } from '@/domain/time';
import { bell } from '@/lib/curve';
import { estimateSnowDensity } from '@/lib/snow';
import { fetchJson } from '@/lib/http';
import type { ProviderContext, WeatherProvider } from '@/providers/types';
import {
  DAILY_FIELDS,
  OPEN_METEO_FORECAST_URL,
  PAST_DAYS,
  pointKey,
  spanFor,
  weatherQuery,
  type WeatherKind,
  type WeatherPoint,
  type WeatherSpan,
} from '../../../server/openMeteo.mjs';
import { cachedCompute, cachedJson } from './fetchCache';

const FIRST_HOUR = at(4);
const LAST_HOUR = at(20);

/** Open-Meteo's free forecast tier. No API key: it is genuinely public. */
const BASE_URL = OPEN_METEO_FORECAST_URL;

/** Open-Meteo will not forecast further out than this. Beyond it, we say so. */
const MAX_FORECAST_DAYS = 16;

/*
 * PAST_DAYS (server/openMeteo.mjs) is seven, not five: the 5-day snow history
 * needs five, and "days since the last storm" is only an honest number as far
 * back as we actually looked. A week is far enough that a bone-dry answer
 * means something.
 */

/** Minimum forward window so "next 5 days" is always covered, even for a same-day NOW request. */
const MIN_FORWARD_DAYS = 7;

/**
 * A calendar day with at least this much snow counts as "a storm" for
 * `daysSinceStorm`. An inch and a half is the point where a skier notices
 * the surface changed; the surface model (`engine/snowClock.ts`) applies a
 * staleness penalty that grows with days since this, and grooming offsets
 * it — so the threshold has to be one that actually refreshes a run.
 */
const STORM_DAY_IN = 1.5;

/** Points per batched outlook request; keeps the URL comfortably short. */
const OUTLOOK_BATCH = 25;

/**
 * How long a fetched forecast reads LIVE before the badge says STALE, counted
 * from when Open-Meteo answered. The forecasts behind these points (NOAA's GFS
 * and RRFS) update every hour, and the proxy shares one copy for up to an hour
 * (two, six days out and beyond; see server/weather.mjs), so a copy is LIVE
 * through one model update and a little slack, and STALE after that. A copy
 * the proxy kept through an Open-Meteo outage carries its real fetch time and
 * so reads STALE, never LIVE.
 */
const FRESHNESS_MINUTES = { today: 90, future: 180 } as const;

/** Points per request to the proxy's shared weather endpoint. */
const PROXY_BATCH = 40;
/** How long the batcher waits to gather the other mountains' requests into one. */
const PROXY_GATHER_MS = 10;

/** A forecast payload and when Open-Meteo produced it (ms). */
interface WeatherEntry {
  payload: OpenMeteoResponse;
  fetchedAt: number;
}

/** The mid-mountain forecast point: the mountain's chosen weather location and forecast elevation. */
export function forecastPointOf(mountain: Mountain): WeatherPoint {
  const { lat, lon } = mountain.weatherLocation.point;
  return { lat, lon, elevationM: Math.round(mountain.weatherLocation.forecastElevationFt / 3.28084) };
}

/** Base and summit, on the mountain itself, for their elevation-corrected temperature and wind. */
export function elevationPointsOf(mountain: Mountain): { base: WeatherPoint; summit: WeatherPoint } {
  const { lat, lon } = mountain.coordinates;
  return {
    base: { lat, lon, elevationM: Math.round(mountain.elevations.baseFt / 3.28084) },
    summit: { lat, lon, elevationM: Math.round(mountain.elevations.summitFt / 3.28084) },
  };
}

/** A place on the drive, at the road's own elevation. */
export function drivePointOf(place: DriveWeatherPoint): WeatherPoint {
  return { ...place.point, elevationM: Math.round(place.elevationFt / 3.28084) };
}

/** The subset of the Open-Meteo response this provider actually reads. */
interface OpenMeteoResponse {
  hourly?: {
    time?: string[];
    temperature_2m?: (number | null)[];
    precipitation?: (number | null)[];
    snowfall?: (number | null)[];
    snow_depth?: (number | null)[];
    precipitation_probability?: (number | null)[];
    windspeed_10m?: (number | null)[];
    windgusts_10m?: (number | null)[];
    winddirection_10m?: (number | null)[];
    cloudcover?: (number | null)[];
    visibility?: (number | null)[];
    freezinglevel_height?: (number | null)[];
  };
  daily?: {
    time?: string[];
    snowfall_sum?: (number | null)[];
  };
}

export interface OpenMeteoWeatherOptions {
  /**
   * The proxy's base URL (`''` is same-origin). Set, forecasts come from its shared cache
   * (`/api/weather`), so riders share one upstream fetch; Open-Meteo is asked directly only for a
   * point the proxy could not serve at all. Unset, every forecast is asked of Open-Meteo directly.
   */
  apiBaseUrl?: string;
  /** Override for tests; production code never needs this. */
  baseUrl?: string;
  /** How long a fetched forecast should be trusted, in minutes. */
  freshnessMinutes?: number;
}

/**
 * Production weather via Open-Meteo.
 *
 * Three forecast points per mountain: the main mid-mountain forecast (hourly
 * + the daily snowfall aggregate) and two elevation-corrected points for base
 * and summit temperature/wind. With a proxy, they come from its shared cache,
 * gathered across every mountain on the screen into one request per kind
 * (`ProxyWeatherBatcher`), so a Today screen costs Open-Meteo nothing when
 * another rider loaded the same mountains within the hour. Without one, or
 * for a point the proxy has neither a fresh nor a stale copy of, the browser
 * asks Open-Meteo directly: it needs no key and serves CORS.
 *
 * What the `elevation` parameter does and doesn't do, stated plainly because
 * an earlier version of this file got it wrong: Open-Meteo lapse-rate-corrects
 * **temperature** to the requested elevation. Wind, snowfall and snow depth
 * are the grid cell's values whatever elevation you ask for. So base and
 * summit *temperatures* here are genuinely different readings; summit wind
 * is the same cell's wind (still useful, since it is the wind at the model's
 * ridge-scale terrain, but not a separate measurement); and snow depth is
 * reported **once**, as `modelSnowDepthIn`, labeled as a model estimate. A
 * measured depth comes from the SNOTEL snowpack provider instead.
 *
 * All timestamps are handled as the mountain's local wall-clock strings
 * (`timezone=auto` returns them that way) and compared as strings. Nothing
 * here goes through `new Date(...)` on a zone-less string, which would parse
 * in the *browser's* zone and shift a Denver forecast by however far away
 * the person reading it happens to be.
 */
export class OpenMeteoWeatherProvider implements WeatherProvider {
  readonly id = 'open-meteo';

  private readonly batcher: ProxyWeatherBatcher | null;

  constructor(private readonly options: OpenMeteoWeatherOptions = {}) {
    this.batcher = options.apiBaseUrl !== undefined ? new ProxyWeatherBatcher(options.apiBaseUrl) : null;
  }

  /** One point's forecast: the client cache, then the proxy's shared copy, then Open-Meteo itself. */
  private entry(kind: WeatherKind, span: WeatherSpan, point: WeatherPoint, ttlMs: number): Promise<WeatherEntry> {
    return cachedCompute(`weather:${kind}:${span}:${pointKey(point)}`, ttlMs, async () => {
      const shared = await this.batcher?.get(kind, span, point);
      if (shared) return shared;
      const payload = await fetchJson<OpenMeteoResponse>(`${this.options.baseUrl ?? BASE_URL}?${weatherQuery(kind, span, [point])}`, {
        timeoutMs: 8000,
      });
      return { payload, fetchedAt: Date.now() };
    });
  }

  async getMountainWeather(
    mountain: Mountain,
    context: ProviderContext,
  ): Promise<Availability<MountainWeather>> {
    if (context.horizonDays > MAX_FORECAST_DAYS) {
      return unavailable(
        this.id,
        `Open-Meteo only forecasts ${MAX_FORECAST_DAYS} days out; this date is ${context.horizonDays} days away.`,
      );
    }

    const ttlMs = (context.horizonDays === 0 ? 10 : 30) * 60 * 1000;
    const span = spanFor(context.horizonDays);
    const elevations = elevationPointsOf(mountain);

    // All three requests go out together; the two elevation points are
    // allowed to fail on their own without taking the forecast down.
    const [mainResult, base, peak] = await Promise.all([
      this.entry('forecast', span, forecastPointOf(mountain), ttlMs).then(
        (result) => ({ ok: true as const, result }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      this.fetchElevationPoint(elevations.base, span, context, ttlMs),
      this.fetchElevationPoint(elevations.summit, span, context, ttlMs),
    ]);

    if (!mainResult.ok) return unavailable(this.id, describeError(mainResult.error));

    const payload = mainResult.result.payload;
    const fetchedAt = new Date(mainResult.result.fetchedAt);
    const hourly = payload.hourly;
    if (
      !hourly?.time ||
      !hourly.temperature_2m ||
      !hourly.snowfall ||
      !hourly.windspeed_10m ||
      !hourly.windgusts_10m
    ) {
      return unavailable(this.id, 'Open-Meteo returned an incomplete hourly forecast.');
    }

    const times = hourly.time;
    const snowfallIn = (index: number): number => ((hourly.snowfall?.[index] ?? 0) as number) / 2.54;

    // ---- Snow accounting, all in local-time string space -----------------
    const targetDate = context.date;
    const dayBefore = addDays(targetDate, -1);
    const dawn = `${targetDate}T06:00`;

    // "Now" for the 72h trailing window: the actual clock for today, midday
    // for a planned future date (the middle of that ski day).
    const referenceMinute = context.horizonDays === 0 ? roundDownToHour(context.now) : at(12);
    const referenceIso = localIsoFor(targetDate, referenceMinute);
    const trailingStartIso = localIsoFor(addDays(targetDate, -3), referenceMinute);

    let overnightSnowIn = 0;
    let recentSnow72hIn = 0;
    const dailyTotals = new Map<DateKey, number>();

    for (let i = 0; i < times.length; i += 1) {
      const iso = times[i];
      if (!iso) continue;
      const inches = snowfallIn(i);
      const date = iso.slice(0, 10);

      if (iso > trailingStartIso && iso <= referenceIso) recentSnow72hIn += inches;

      // Overnight = 6pm the day before through 6am of the target date.
      if ((date === dayBefore && hourOf(iso) >= 18) || (date === targetDate && iso < dawn)) {
        overnightSnowIn += inches;
      }

      // Per-calendar-day totals for everything before the target's dawn.
      if (iso < dawn) dailyTotals.set(date, (dailyTotals.get(date) ?? 0) + inches);
    }

    const daysSinceStorm = computeDaysSinceStorm(targetDate, overnightSnowIn, dailyTotals);

    // ---- The target day's hours -----------------------------------------
    const targetHours: HourlyWeather[] = [];
    for (const minute of minuteRange(FIRST_HOUR, LAST_HOUR, HOUR)) {
      const index = times.indexOf(localIsoFor(targetDate, minute));
      if (index === -1) continue;

      const tempF = celsiusToF(hourly.temperature_2m[index] ?? 0);
      const windMph = kmhToMph(hourly.windspeed_10m[index] ?? 0);
      const gustMph = kmhToMph(hourly.windgusts_10m[index] ?? windMph * 1.5);
      const cloudPct = hourly.cloudcover?.[index] ?? 50;
      const visibilityM = hourly.visibility?.[index] ?? 16000;

      const daylight = bell(minute, at(12, 30), 260);
      const sunFactor = clamp01((1 - cloudPct / 100) * (0.3 + 0.9 * daylight));

      const freezingLevelM = hourly.freezinglevel_height?.[index];

      targetHours.push({
        minute,
        snowfallIn: round2(snowfallIn(index)),
        temperatureF: Math.round(tempF),
        windMph: Math.round(windMph),
        windGustMph: Math.round(gustMph),
        sunFactor: round2(sunFactor),
        visibility: round2(clamp01(visibilityM / 16000)),
        density: round2(estimateSnowDensity(tempF)),
        precipitationProbability: hourly.precipitation_probability?.[index] ?? undefined,
        cloudCoverPct: hourly.cloudcover?.[index] ?? undefined,
        windDirectionDeg: hourly.winddirection_10m?.[index] ?? undefined,
        freezingLevelFt:
          freezingLevelM === undefined || freezingLevelM === null
            ? undefined
            : Math.round(freezingLevelM * 3.28084),
      });
    }

    if (targetHours.length === 0) {
      return unavailable(this.id, 'Open-Meteo did not return hours for the requested date.');
    }

    // The model's snow depth at the forecast point, read once at the anchor hour.
    let anchorIndex = times.indexOf(referenceIso);
    if (anchorIndex === -1) anchorIndex = times.findIndex((iso) => iso.startsWith(targetDate));
    const depthM = anchorIndex === -1 ? null : (hourly.snow_depth?.[anchorIndex] ?? null);
    const modelSnowDepthIn = depthM === null || depthM === undefined ? null : round1(depthM * 39.3701);

    const freshnessMinutes =
      this.options.freshnessMinutes ??
      (context.horizonDays === 0 ? FRESHNESS_MINUTES.today : FRESHNESS_MINUTES.future);
    const validUntil = new Date(fetchedAt.getTime() + freshnessMinutes * 60 * 1000);

    return ok(
      {
        overnightSnowIn: round1(overnightSnowIn),
        recentSnow72hIn: round1(recentSnow72hIn),
        daysSinceStorm,
        hourly: targetHours,
        summary: summarize(targetHours, daysSinceStorm),
        base,
        peak,
        snowHistory: withRecent(buildSnowHistory(payload.daily, context.today), payload.hourly, context),
        modelSnowDepthIn,
      },
      {
        source: 'live',
        observation: observationForHorizon(context.horizonDays),
        confidence: confidenceForHorizon(context.horizonDays),
        provider: this.id,
        horizonDays: context.horizonDays,
        fetchedAt: fetchedAt.toISOString(),
        validUntil: validUntil.toISOString(),
      },
    );
  }

  /**
   * The snowfall strip for every mountain. Same point, same elevation, same
   * `daily=snowfall_sum` and the same `buildSnowHistory` as
   * `getMountainWeather`, so a mountain's "next 5 days" here is the number
   * its own page shows. With a proxy, it is cut from the shared forecast the
   * mountain page reads; without one (or for a point the proxy can't serve),
   * a few multi-location requests to Open-Meteo cover every mountain.
   */
  async getSnowOutlooks(
    mountains: Mountain[],
    context: ProviderContext,
  ): Promise<Record<string, Availability<SnowHistory>>> {
    const out: Record<string, Availability<SnowHistory>> = {};
    let direct = mountains;
    if (this.batcher) {
      const batcher = this.batcher;
      const shared = await Promise.all(
        mountains.map((mountain) => {
          const point = forecastPointOf(mountain);
          return cachedCompute(`weather:outlook:near:${pointKey(point)}`, 30 * 60 * 1000, async () => {
            const entry = await batcher.get('outlook', 'near', point);
            if (!entry) throw new Error('The shared forecast has no copy of this point.');
            return entry;
          }).catch(() => null);
        }),
      );
      mountains.forEach((mountain, index) => {
        const entry = shared[index];
        if (entry) out[mountain.id] = this.outlookFrom(entry.payload, new Date(entry.fetchedAt), context);
      });
      direct = mountains.filter((_, index) => !shared[index]);
    }
    if (direct.length > 0) await this.directOutlooks(direct, context, out);
    return out;
  }

  /**
   * The road's weather, hour by hour. Open-Meteo stamps snowfall and gusts at the END of the hour they
   * cover, so the hour a rider drives through at 7:20 is the one stamped 8:00. A place that fails is left
   * out; the caller says there is no forecast there rather than guessing it from the next one.
   */
  async getDriveWeather(points: readonly DriveWeatherPoint[], context: ProviderContext): Promise<Availability<DriveWeather>> {
    const ttlMs = (context.horizonDays === 0 ? 10 : 30) * 60 * 1000;
    const span = spanFor(context.horizonDays);
    const entries = await Promise.all(points.map((place) => this.entry('drive', span, drivePointOf(place), ttlMs).catch(() => null)));
    const out: DriveWeather = {};
    const fetched: number[] = [];
    points.forEach((place, index) => {
      const entry = entries[index];
      const hours = driveHours(entry?.payload.hourly, context.date);
      if (!entry || hours.length === 0) return;
      out[place.id] = hours;
      fetched.push(entry.fetchedAt);
    });
    if (fetched.length === 0) return unavailable(this.id, 'No forecast for the road right now.');
    const oldest = Math.min(...fetched);
    const freshness = context.horizonDays === 0 ? FRESHNESS_MINUTES.today : FRESHNESS_MINUTES.future;
    return ok(out, {
      source: 'live',
      observation: 'forecast',
      confidence: confidenceForHorizon(context.horizonDays),
      provider: this.id,
      horizonDays: context.horizonDays,
      fetchedAt: new Date(oldest).toISOString(),
      validUntil: new Date(oldest + freshness * 60 * 1000).toISOString(),
    });
  }

  private outlookFrom(payload: OpenMeteoResponse | undefined, fetchedAt: Date, context: ProviderContext): Availability<SnowHistory> {
    const history = withRecent(buildSnowHistory(payload?.daily, context.today), payload?.hourly, context);
    return history
      ? ok(history, {
          source: 'live',
          observation: 'forecast',
          confidence: 'medium',
          provider: this.id,
          horizonDays: 0,
          fetchedAt: fetchedAt.toISOString(),
          validUntil: new Date(fetchedAt.getTime() + FRESHNESS_MINUTES.future * 60 * 1000).toISOString(),
        })
      : unavailable(this.id, 'Open-Meteo returned no daily snowfall for this point.');
  }

  /** Outlooks straight from Open-Meteo: comma-separated points, one result per point, in order. */
  private async directOutlooks(
    mountains: Mountain[],
    context: ProviderContext,
    out: Record<string, Availability<SnowHistory>>,
  ): Promise<void> {
    const chunks: Mountain[][] = [];
    for (let i = 0; i < mountains.length; i += OUTLOOK_BATCH) chunks.push(mountains.slice(i, i + OUTLOOK_BATCH));

    await Promise.all(
      chunks.map(async (chunk) => {
        const base = this.options.baseUrl ?? BASE_URL;
        const points = chunk.map(forecastPointOf);
        const params = new URLSearchParams({
          latitude: points.map((point) => point.lat.toFixed(4)).join(','),
          longitude: points.map((point) => point.lon.toFixed(4)).join(','),
          elevation: points.map((point) => String(point.elevationM)).join(','),
          daily: DAILY_FIELDS.join(','),
          // Hourly snowfall only: enough for the last 24 hours and the next six.
          hourly: 'snowfall',
          forecast_days: String(MIN_FORWARD_DAYS),
          past_days: String(PAST_DAYS),
          timezone: 'auto',
          precipitation_unit: 'mm',
        });
        try {
          const result = await cachedJson<OpenMeteoResponse | OpenMeteoResponse[]>(`${base}?${params.toString()}`, {
            timeoutMs: 10000,
            ttlMs: 30 * 60 * 1000,
          });
          const payloads = Array.isArray(result.value) ? result.value : [result.value];
          const fetchedAt = new Date(result.fetchedAt);
          chunk.forEach((mountain, index) => {
            out[mountain.id] = this.outlookFrom(payloads.length === chunk.length ? payloads[index] : undefined, fetchedAt, context);
          });
        } catch (error) {
          for (const mountain of chunk) out[mountain.id] = unavailable(this.id, describeError(error));
        }
      }),
    );
  }

  /**
   * One point on the mountain: the same coordinates at base or summit
   * elevation, so Open-Meteo's own lapse-rate correction gives the
   * temperature at that height. Returns `null` on any failure — never a copy
   * of the other elevation's reading.
   */
  private async fetchElevationPoint(
    point: WeatherPoint,
    span: WeatherSpan,
    context: ProviderContext,
    ttlMs: number,
  ): Promise<ElevationConditions | null> {
    try {
      const { payload, fetchedAt } = await this.entry('point', span, point, ttlMs);
      const hourly = payload.hourly;
      if (!hourly?.time || !hourly.temperature_2m || !hourly.windspeed_10m) return null;

      const anchorMinute = context.horizonDays === 0 ? roundDownToHour(context.now) : at(12);
      let index = hourly.time.indexOf(localIsoFor(context.date, anchorMinute));
      if (index === -1) index = hourly.time.findIndex((iso) => iso.startsWith(context.date));
      if (index === -1) return null;

      const windMph = kmhToMph(hourly.windspeed_10m[index] ?? 0);
      const gustMph = kmhToMph(hourly.windgusts_10m?.[index] ?? windMph * 1.5);

      return {
        temperatureF: Math.round(celsiusToF(hourly.temperature_2m[index] ?? 0)),
        windMph: Math.round(windMph),
        windGustMph: Math.round(gustMph),
        timestamp: new Date(fetchedAt).toISOString(),
        source: this.id,
      };
    } catch {
      return null;
    }
  }
}

type ProxyKind = WeatherKind | 'outlook';

interface QueuedPoint {
  point: WeatherPoint;
  waiters: ((entry: WeatherEntry | null) => void)[];
}

/**
 * Gathers the forecast points every mountain on a screen asks for within a
 * few milliseconds into one `/api/weather` request per kind and span (forty
 * points at most), sorted so riders asking about the same mountains send the
 * same URL. A point the proxy answers null for, or a request that fails,
 * resolves to null: the caller then asks Open-Meteo directly.
 */
class ProxyWeatherBatcher {
  private readonly queues = new Map<string, Map<string, QueuedPoint>>();

  constructor(private readonly apiBaseUrl: string) {}

  get(kind: ProxyKind, span: WeatherSpan, point: WeatherPoint): Promise<WeatherEntry | null> {
    const group = `${kind}|${span}`;
    let queue = this.queues.get(group);
    if (!queue) {
      queue = new Map();
      this.queues.set(group, queue);
      setTimeout(() => void this.flush(kind, span, group), PROXY_GATHER_MS);
    }
    const key = pointKey(point);
    let queued = queue.get(key);
    if (!queued) {
      queued = { point, waiters: [] };
      queue.set(key, queued);
    }
    const waiting = queued;
    return new Promise((resolve) => waiting.waiters.push(resolve));
  }

  private async flush(kind: ProxyKind, span: WeatherSpan, group: string): Promise<void> {
    const queue = this.queues.get(group);
    this.queues.delete(group);
    if (!queue) return;
    const items = [...queue.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const requests: Promise<void>[] = [];
    for (let i = 0; i < items.length; i += PROXY_BATCH) requests.push(this.request(kind, span, items.slice(i, i + PROXY_BATCH)));
    await Promise.all(requests);
  }

  private async request(kind: ProxyKind, span: WeatherSpan, items: [string, QueuedPoint][]): Promise<void> {
    let entries: (WeatherEntry | null)[] = items.map(() => null);
    try {
      const points = encodeURIComponent(items.map(([key]) => key).join('|'));
      const body = await fetchJson<{ results?: unknown[] }>(`${this.apiBaseUrl}/api/weather?kind=${kind}&span=${span}&points=${points}`, {
        timeoutMs: 15000,
      });
      if (Array.isArray(body.results) && body.results.length === items.length) entries = body.results.map(sharedEntry);
    } catch {
      // Every point here falls back to Open-Meteo directly.
    }
    items.forEach(([, queued], index) => queued.waiters.forEach((resolve) => resolve(entries[index] ?? null)));
  }
}

/** One result from `/api/weather`, or null when it isn't one. */
function sharedEntry(raw: unknown): WeatherEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const { payload, fetchedAt } = raw as { payload?: unknown; fetchedAt?: unknown };
  const at = typeof fetchedAt === 'string' ? Date.parse(fetchedAt) : NaN;
  if (!payload || typeof payload !== 'object' || !Number.isFinite(at)) return null;
  return { payload: payload as OpenMeteoResponse, fetchedAt: at };
}

/** One day's hours on the road. An hour missing any of its numbers is no evidence, so it is dropped, not zeroed. */
function driveHours(hourly: OpenMeteoResponse['hourly'], date: DateKey): DriveHour[] {
  if (!hourly?.time) return [];
  return minuteRange(0, 23 * HOUR, HOUR).flatMap((from) => {
    const index = hourly.time!.indexOf(isoHoursFrom(date, from, 1));
    const [snowCm, gustKmh, visibilityM] = [hourly.snowfall?.[index], hourly.windgusts_10m?.[index], hourly.visibility?.[index]];
    if (snowCm == null || gustKmh == null || visibilityM == null) return [];
    return [{ from, snowfallIn: round2(snowCm / 2.54), gustMph: Math.round(kmhToMph(gustKmh)), visibilityMiles: round2(visibilityM / 1609.34) }];
  });
}

/**
 * Days since the last calendar day that delivered a real refresh of snow,
 * walking back from the target date. `0` when the target's own overnight
 * brought an inch or more. When no such day exists anywhere in the window we
 * looked at, the answer is the size of that window — "at least this long",
 * which is the most the data can honestly say — never a fabricated "forever".
 */
export function computeDaysSinceStorm(
  targetDate: DateKey,
  overnightSnowIn: number,
  dailyTotals: Map<DateKey, number>,
): number {
  if (overnightSnowIn >= 1) return 0;
  let daysExamined = 0;
  for (let d = 1; d <= PAST_DAYS + MAX_FORECAST_DAYS; d += 1) {
    const total = dailyTotals.get(addDays(targetDate, -d));
    if (total === undefined) break;
    daysExamined = d;
    if (total >= STORM_DAY_IN) return d;
  }
  return Math.max(1, daysExamined);
}

/**
 * Five-day-back / five-day-forward snowfall from Open-Meteo's own daily
 * aggregate — not summed by hand from the hourly series, so it matches
 * whatever day-boundary convention the provider itself uses. Anchored to
 * `today`, not to whichever date is being planned: it describes the
 * mountain's snow cycle, independent of which day the user is looking at.
 */
function buildSnowHistory(daily: OpenMeteoResponse['daily'], today: DateKey): SnowHistory | null {
  if (!daily?.time || !daily.snowfall_sum) return null;
  const todayIndex = daily.time.indexOf(today);
  if (todayIndex === -1) return null;

  const dayAt = (offset: number, kind: DailySnowfall['kind']): DailySnowfall | null => {
    const index = todayIndex + offset;
    const date = daily.time?.[index];
    const cm = daily.snowfall_sum?.[index];
    if (date === undefined || cm === undefined || cm === null) return null;
    return { date, snowfallIn: round1(cm / 2.54), kind };
  };

  const past = [-5, -4, -3, -2, -1]
    .map((offset) => dayAt(offset, 'modeled'))
    .filter((day): day is DailySnowfall => day !== null);
  const future = [1, 2, 3, 4, 5]
    .map((offset) => dayAt(offset, 'forecast'))
    .filter((day): day is DailySnowfall => day !== null);

  if (past.length === 0 && future.length === 0) return null;

  return {
    past,
    pastTotalIn: round1(past.reduce((sum, day) => sum + day.snowfallIn, 0)),
    future,
    futureTotalIn: round1(future.reduce((sum, day) => sum + day.snowfallIn, 0)),
  };
}

function withRecent(
  history: SnowHistory | null,
  hourly: OpenMeteoResponse['hourly'],
  context: ProviderContext,
): SnowHistory | null {
  return history ? { ...history, recent: buildRecentSnow(hourly, context.today, context.now) } : null;
}

/**
 * The last 24 hours and the next six, from the model's hourly snowfall.
 * Open-Meteo stamps each hour's snowfall at the *end* of that hour, so the
 * hour in progress is the one stamped at the next whole hour, and "the last
 * 24 hours" is every stamp after (now - 24h) up to the current hour.
 * `null` when the series doesn't cover both, rather than a partial sum
 * presented as the whole.
 */
export function buildRecentSnow(
  hourly: OpenMeteoResponse['hourly'],
  today: DateKey,
  now: MinuteOfDay,
): RecentSnow | null {
  if (!hourly?.time || !hourly.snowfall) return null;
  const current = roundDownToHour(now);
  const from = isoHoursFrom(today, current, -24);
  const ref = isoHoursFrom(today, current, 0);
  const inProgress = isoHoursFrom(today, current, 1);
  const until = isoHoursFrom(today, current, 6);

  let last24hIn = 0;
  let next6hIn = 0;
  let hoursBack = 0;
  let nowInPerHour: number | null = null;
  hourly.time.forEach((iso, index) => {
    const cm = hourly.snowfall?.[index];
    if (cm == null) return;
    const inches = cm / 2.54;
    if (iso > from && iso <= ref) {
      last24hIn += inches;
      hoursBack += 1;
    }
    if (iso > ref && iso <= until) next6hIn += inches;
    if (iso === inProgress) nowInPerHour = inches;
  });
  if (hoursBack < 24 || nowInPerHour === null) return null;
  return { last24hIn: round1(last24hIn), nowInPerHour: round2(nowInPerHour), next6hIn: round1(next6hIn) };
}

/** The local timestamp `hours` from `minute` on `date`, across midnight either way. */
function isoHoursFrom(date: DateKey, minute: MinuteOfDay, hours: number): string {
  const total = minute + hours * HOUR;
  const dayShift = Math.floor(total / (24 * HOUR));
  return localIsoFor(addDays(date, dayShift), total - dayShift * 24 * HOUR);
}

function roundDownToHour(minute: MinuteOfDay): MinuteOfDay {
  return Math.floor(minute / HOUR) * HOUR;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'Open-Meteo request failed.';
}

const celsiusToF = (c: number): number => c * 1.8 + 32;
const kmhToMph = (kmh: number): number => kmh * 0.621371;
const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

/** "2026-01-17T09:00" — matches Open-Meteo's `timezone=auto` local timestamps. */
function localIsoFor(date: string, minute: MinuteOfDay): string {
  const hour = Math.floor(minute / HOUR);
  const min = minute % HOUR;
  return `${date}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function hourOf(iso: string): number {
  const match = /T(\d{2}):/.exec(iso);
  return match ? Number(match[1]) : 0;
}

function summarize(hourly: HourlyWeather[], daysSinceStorm: number): string {
  const totalSnow = hourly.reduce((sum, hour) => sum + hour.snowfallIn, 0);
  const peakGust = Math.max(...hourly.map((hour) => hour.windGustMph));
  const windNote = peakGust > 40 ? ' Strong wind through the day.' : '';
  if (totalSnow > 3) return `Active snow expected: around ${totalSnow.toFixed(1)}" through the day.${windNote}`;
  if (totalSnow > 0.3) return `Light snow expected.${windNote}`;
  if (daysSinceStorm <= 2) return `Between systems, mostly firm and fast.${windNote}`;
  return `Dry pattern. Groomers are the play.${windNote}`;
}
