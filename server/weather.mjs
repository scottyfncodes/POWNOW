/**
 * Shared weather: Open-Meteo forecasts fetched once for every rider.
 *
 * The browser used to ask Open-Meteo for three forecasts per mountain on
 * every page load, so upstream use grew with riders and reloads, and every
 * rider behind one address shared one rate limit. Here each forecast point is
 * fetched at most once per refresh window and kept for everyone:
 *
 *   1. memory, per instance;
 *   2. the shared store (Neon `weather_cache`), so instances share one copy;
 *   3. Open-Meteo, for the points still missing or past their window, in one
 *      multi-location request per kind and span. A point already being
 *      fetched for another rider is awaited, not fetched again.
 *
 * Refresh windows follow the source, not the riders: NOAA's GFS and RRFS, the
 * North American models behind these forecasts, update every hour, so a copy
 * younger than an hour is as current as Open-Meteo can be. Six to fourteen
 * days out, two hours.
 *
 * When Open-Meteo fails or rate-limits, the last good copy is served for up
 * to STALE_LIMIT_MS with the time it was really fetched, so the app labels it
 * STALE, never LIVE; past that limit the point is `null` and the app says the
 * forecast is unavailable. After a 429 nothing is asked of Open-Meteo for
 * BACKOFF_MS: retrying straight into a rate limit only extends it.
 *
 * Open-Meteo's free tier (open-meteo.com/en/terms): non-commercial use, fewer
 * than 10,000 calls a day, 5,000 an hour, 600 a minute; data under CC BY 4.0.
 * Worst case, with every mountain's every forecast kept warm all day, this
 * stays near 8,200 calls a day (see docs/data-sources-and-permissions.md).
 */
import { OPEN_METEO_FORECAST_URL, pointKey, weatherQuery } from './openMeteo.mjs';

const MINUTE = 60_000;
export const REFRESH_MS = { near: 60 * MINUTE, far: 120 * MINUTE };
export const STALE_LIMIT_MS = 6 * 60 * MINUTE;
export const BACKOFF_MS = 2 * MINUTE;
/** Locations per upstream request: keeps the URL short and one failure small. */
export const UPSTREAM_BATCH = 40;
const UPSTREAM_TIMEOUT_MS = 10_000;

const cacheKey = (kind, span, point) => `${kind}:${span}:${pointKey(point)}`;

/**
 * `store` is `{ getMany(keys) -> Map<key, { payload, fetchedAt }>, putMany(entries) }`, or null for memory
 * only. A store failure never fails a request: it only costs a fetch.
 */
export function createWeatherService({ store = null, fetchImpl = (...args) => fetch(...args), baseUrl = OPEN_METEO_FORECAST_URL, log = console } = {}) {
  /** key -> { payload, fetchedAt (ms) } */
  const memory = new Map();
  /** key -> Promise<entry | null>, for points being fetched right now. */
  const inFlight = new Map();
  let backoffUntil = 0;
  const stats = { upstreamRequests: 0, upstreamLocations: 0, upstreamFailures: 0, servedStale: 0 };

  const remember = (key, entry) => {
    const known = memory.get(key);
    if (!known || known.fetchedAt < entry.fetchedAt) memory.set(key, entry);
  };

  /** One upstream request for `items` ({ key, point }); resolves to Map<key, entry>, or throws. */
  async function fetchUpstream(kind, span, items, nowMs) {
    stats.upstreamRequests += 1;
    stats.upstreamLocations += items.length;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(`${baseUrl}?${weatherQuery(kind, span, items.map((item) => item.point))}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 429) {
      backoffUntil = nowMs + BACKOFF_MS;
      throw new Error('Open-Meteo rate limit reached (429).');
    }
    if (!response.ok) throw new Error(`Open-Meteo answered ${response.status}.`);
    const body = await response.json();
    const payloads = Array.isArray(body) ? body : [body];
    if (payloads.length !== items.length || payloads.some((payload) => !payload || typeof payload !== 'object' || !payload.hourly)) {
      throw new Error('Open-Meteo returned a response this proxy does not recognize.');
    }
    const fetched = new Map();
    items.forEach((item, index) => fetched.set(item.key, { payload: payloads[index], fetchedAt: nowMs }));
    return fetched;
  }

  const isFresh = (span, entry, nowMs) => Boolean(entry) && nowMs - entry.fetchedAt < REFRESH_MS[span];

  /** The shared store, then Open-Meteo, for points memory can't answer: Map<key, entry | null>. */
  async function resolveMissing(kind, span, items, nowMs) {
    if (store) {
      try {
        for (const [key, entry] of await store.getMany(items.map((item) => item.key))) remember(key, entry);
      } catch (error) {
        log.warn(`[open-meteo] shared cache read failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const needed = items.filter((item) => !isFresh(span, memory.get(item.key), nowMs));
    if (needed.length > 0 && nowMs >= backoffUntil) {
      const chunks = [];
      for (let i = 0; i < needed.length; i += UPSTREAM_BATCH) chunks.push(needed.slice(i, i + UPSTREAM_BATCH));
      await Promise.all(
        chunks.map(async (chunk) => {
          let fetched;
          try {
            fetched = await fetchUpstream(kind, span, chunk, nowMs);
          } catch (error) {
            stats.upstreamFailures += 1;
            log.warn(`[open-meteo] ${kind}/${span} for ${chunk.length} points failed: ${error instanceof Error ? error.message : String(error)}`);
            return;
          }
          for (const [key, entry] of fetched) remember(key, entry);
          if (store) {
            await store.putMany([...fetched].map(([key, entry]) => ({ key, ...entry }))).catch((error) =>
              log.warn(`[open-meteo] shared cache write failed: ${error instanceof Error ? error.message : String(error)}`),
            );
          }
        }),
      );
    }
    return new Map(items.map((item) => [item.key, memory.get(item.key) ?? null]));
  }

  /**
   * One entry per point, in order: `{ payload, fetchedAt }` (fetchedAt in ms, when Open-Meteo answered) or
   * null when there is neither a fresh copy nor a stale one inside STALE_LIMIT_MS.
   */
  async function get(kind, span, points, nowMs = Date.now()) {
    const keys = points.map((point) => cacheKey(kind, span, point));

    // Claim every point nobody is resolving yet before the first await, so a rider arriving a moment later
    // joins this work instead of starting a second fetch of the same point.
    const mine = [];
    keys.forEach((key, index) => {
      if (isFresh(span, memory.get(key), nowMs) || inFlight.has(key)) return;
      if (mine.some((item) => item.key === key)) return;
      mine.push({ key, point: points[index] });
    });
    if (mine.length > 0) {
      const work = resolveMissing(kind, span, mine, nowMs);
      for (const item of mine) {
        const entry = work.then((resolved) => resolved.get(item.key) ?? null);
        inFlight.set(item.key, entry);
        entry.finally(() => {
          if (inFlight.get(item.key) === entry) inFlight.delete(item.key);
        });
      }
    }

    const pending = await Promise.all(keys.map((key) => inFlight.get(key) ?? null));
    return keys.map((key, index) => {
      const entry = pending[index] ?? memory.get(key) ?? null;
      if (!entry) return null;
      if (isFresh(span, entry, nowMs)) return entry;
      if (nowMs - entry.fetchedAt <= STALE_LIMIT_MS) {
        stats.servedStale += 1;
        return entry;
      }
      return null;
    });
  }

  return { get, stats, isFresh };
}

/**
 * The shared store over Neon's HTTP driver: one row per point (kind, span, point), overwritten in place,
 * so the table never grows past the number of points the app can ask about.
 */
export function createNeonWeatherStore(sql) {
  return {
    async getMany(keys) {
      const rows = await sql.query('SELECT key, payload, fetched_at FROM weather_cache WHERE key = ANY($1::text[])', [keys]);
      return new Map(rows.map((row) => [row.key, { payload: row.payload, fetchedAt: new Date(row.fetched_at).getTime() }]));
    },
    async putMany(entries) {
      // A few rows per statement: a far forecast is tens of kilobytes.
      for (let i = 0; i < entries.length; i += 8) {
        const chunk = entries.slice(i, i + 8);
        await sql.query(
          `INSERT INTO weather_cache (key, payload, fetched_at)
           SELECT k, p::jsonb, f FROM unnest($1::text[], $2::text[], $3::timestamptz[]) AS t(k, p, f)
           ON CONFLICT (key) DO UPDATE SET payload = EXCLUDED.payload, fetched_at = EXCLUDED.fetched_at
           WHERE weather_cache.fetched_at < EXCLUDED.fetched_at`,
          [chunk.map((entry) => entry.key), chunk.map((entry) => JSON.stringify(entry.payload)), chunk.map((entry) => new Date(entry.fetchedAt).toISOString())],
        );
      }
    },
  };
}
