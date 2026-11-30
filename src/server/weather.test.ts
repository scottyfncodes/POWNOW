import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parsePointKey, type WeatherPoint } from '../../server/openMeteo.mjs';
import { SUPPORTED_WEATHER_POINTS } from '../../server/supported.mjs';
import {
  BACKOFF_MS,
  createWeatherService,
  REFRESH_MS,
  STALE_LIMIT_MS,
  UPSTREAM_BATCH,
  type WeatherEntry,
  type WeatherStore,
} from '../../server/weather.mjs';

/**
 * The shared weather cache: Open-Meteo is asked once per point per refresh window, whoever asks and however
 * many ask at once, and an outage serves the last good copy with its real age. Open-Meteo is a stub that
 * counts requests and locations; nothing here reaches the network or a database.
 */

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-01T14:00:00Z');
const FORECAST = SUPPORTED_WEATHER_POINTS.forecast.map((key) => parsePointKey(key)!) as WeatherPoint[];
const ELEVATION = SUPPORTED_WEATHER_POINTS.point.map((key) => parsePointKey(key)!) as WeatherPoint[];
const quiet = { warn: () => undefined, info: () => undefined };

/** An Open-Meteo that answers every location with a payload naming its request, or with `status`. */
function stubOpenMeteo(status = 200) {
  const state = { requests: 0, locations: 0, status, urls: [] as string[] };
  const fetchImpl = vi.fn(async (raw: string | URL | Request) => {
    const url = new URL(String(raw));
    state.urls.push(url.toString());
    state.requests += 1;
    const n = (url.searchParams.get('latitude') ?? '').split(',').length;
    state.locations += n;
    await new Promise((resolve) => setTimeout(resolve, 2));
    if (state.status !== 200) return new Response('{"error":true}', { status: state.status });
    const one = (i: number) => ({
      latitude: Number(url.searchParams.get('latitude')!.split(',')[i]),
      hourly: { time: ['2026-12-01T00:00'], snowfall: [0.4], temperature_2m: [-6] },
      daily: { time: ['2026-12-01'], snowfall_sum: [1.2] },
      request: state.requests,
    });
    const body = n === 1 ? one(0) : Array.from({ length: n }, (_, i) => one(i));
    return new Response(JSON.stringify(body), { status: 200 });
  });
  return { state, fetchImpl: fetchImpl as unknown as typeof fetch };
}

/** A shared store in memory: what Neon holds, shared by every instance given it. */
function memoryStore(): WeatherStore & { rows: Map<string, WeatherEntry> } {
  const rows = new Map<string, WeatherEntry>();
  return {
    rows,
    async getMany(keys) {
      return new Map(keys.flatMap((key) => (rows.has(key) ? [[key, rows.get(key)!] as const] : [])));
    },
    async putMany(entries) {
      for (const { key, ...entry } of entries) rows.set(key, entry);
    },
  };
}

describe('shared weather: what Open-Meteo is asked', () => {
  it('cold: one multi-location request for a whole Today field, then nothing while it is fresh', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const weather = createWeatherService({ fetchImpl, log: quiet });
    const field = FORECAST.slice(0, 28);

    const first = await weather.get('forecast', 'near', field, T0);
    expect(state).toMatchObject({ requests: 1, locations: 28 });
    expect(first.every((entry) => entry?.fetchedAt === T0)).toBe(true);
    // Each location gets its own payload, in order.
    expect(first.map((entry) => (entry!.payload as { latitude: number }).latitude)).toEqual(field.map((point) => point.lat));

    await weather.get('forecast', 'near', field, T0 + 59 * MINUTE);
    expect(state.requests).toBe(1);
  });

  it('concurrent riders: one upstream request however many ask at the same moment', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const weather = createWeatherService({ store: memoryStore(), fetchImpl, log: quiet });
    const field = FORECAST.slice(0, 28);
    const answers = await Promise.all(Array.from({ length: 25 }, () => weather.get('forecast', 'near', field, T0)));
    expect(state).toMatchObject({ requests: 1, locations: 28 });
    expect(answers.every((answer) => answer.every((entry) => entry !== null))).toBe(true);
  });

  it('riders asking about overlapping fields fetch only the points nobody has yet', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const weather = createWeatherService({ fetchImpl, log: quiet });
    await weather.get('forecast', 'near', FORECAST.slice(0, 20), T0);
    await weather.get('forecast', 'near', FORECAST.slice(10, 30), T0 + MINUTE);
    expect(state).toMatchObject({ requests: 2, locations: 30 });
  });

  it('a second instance reads the shared store instead of asking Open-Meteo again', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const store = memoryStore();
    await createWeatherService({ store, fetchImpl, log: quiet }).get('point', 'near', ELEVATION.slice(0, 56), T0);
    const requestsAfterFirst = state.requests;
    const answers = await createWeatherService({ store, fetchImpl, log: quiet }).get('point', 'near', ELEVATION.slice(0, 56), T0 + 5 * MINUTE);
    expect(state.requests).toBe(requestsAfterFirst);
    expect(answers.every((entry) => entry?.fetchedAt === T0)).toBe(true);
  });

  it(`splits a big field into requests of ${UPSTREAM_BATCH} locations`, async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    await createWeatherService({ fetchImpl, log: quiet }).get('point', 'near', ELEVATION.slice(0, 56), T0);
    expect(state).toMatchObject({ requests: 2, locations: 56 });
  });

  it('refreshes after the window: hourly near, every two hours far', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const weather = createWeatherService({ fetchImpl, log: quiet });
    const field = FORECAST.slice(0, 3);
    await weather.get('forecast', 'near', field, T0);
    await weather.get('forecast', 'far', field, T0);
    await weather.get('forecast', 'near', field, T0 + REFRESH_MS.near);
    await weather.get('forecast', 'far', field, T0 + REFRESH_MS.near);
    expect(state.requests).toBe(3);
    await weather.get('forecast', 'far', field, T0 + REFRESH_MS.far);
    expect(state.requests).toBe(4);
  });

  it('asks for the same forecast the browser would: hourly fields, past week, the span in days', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const weather = createWeatherService({ fetchImpl, log: quiet });
    await weather.get('forecast', 'far', FORECAST.slice(0, 1), T0);
    await weather.get('point', 'near', ELEVATION.slice(0, 1), T0);
    const [forecast, point] = state.urls.map((url) => new URL(url).searchParams);
    expect(forecast!.get('hourly')).toContain('freezinglevel_height');
    expect(forecast!.get('daily')).toBe('snowfall_sum');
    expect(forecast!.get('past_days')).toBe('7');
    expect(forecast!.get('forecast_days')).toBe('16');
    expect(point!.get('hourly')).toBe('temperature_2m,windspeed_10m,windgusts_10m');
    expect(point!.get('forecast_days')).toBe('7');
  });
});

describe('shared weather: outages', () => {
  it('serves the last good copy with its real fetch time when Open-Meteo rate-limits, then backs off', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const weather = createWeatherService({ fetchImpl, log: quiet });
    const field = FORECAST.slice(0, 4);
    await weather.get('forecast', 'near', field, T0);

    state.status = 429;
    const later = T0 + 2 * 60 * MINUTE;
    const stale = await weather.get('forecast', 'near', field, later);
    expect(state.requests).toBe(2);
    expect(stale.every((entry) => entry?.fetchedAt === T0)).toBe(true);
    expect(weather.isFresh('near', stale[0]!, later)).toBe(false);

    // Inside the back-off nothing is asked of Open-Meteo, and the stale copy still answers.
    await weather.get('forecast', 'near', field, later + BACKOFF_MS - 1);
    expect(state.requests).toBe(2);
    await weather.get('forecast', 'near', field, later + BACKOFF_MS);
    expect(state.requests).toBe(3);
    expect(weather.stats.servedStale).toBeGreaterThan(0);
  });

  it(`serves nothing past ${STALE_LIMIT_MS / 3_600_000} hours old: the app then says the forecast is unavailable`, async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const weather = createWeatherService({ fetchImpl, log: quiet });
    const field = FORECAST.slice(0, 2);
    await weather.get('forecast', 'near', field, T0);
    state.status = 503;
    expect(await weather.get('forecast', 'near', field, T0 + STALE_LIMIT_MS + MINUTE)).toEqual([null, null]);
  });

  it('a cold point with Open-Meteo down is null, never an invented forecast', async () => {
    const { fetchImpl } = stubOpenMeteo(500);
    expect(await createWeatherService({ fetchImpl, log: quiet }).get('forecast', 'near', FORECAST.slice(0, 2), T0)).toEqual([null, null]);
  });

  it('a broken shared store costs a fetch, never the request', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const broken: WeatherStore = {
      getMany: async () => {
        throw new Error('database unreachable');
      },
      putMany: async () => {
        throw new Error('database unreachable');
      },
    };
    const answers = await createWeatherService({ store: broken, fetchImpl, log: quiet }).get('forecast', 'near', FORECAST.slice(0, 3), T0);
    expect(state.requests).toBe(1);
    expect(answers.every((entry) => entry !== null)).toBe(true);
  });
});

/* ------------------------------------------------------------------ the route */

type Server = typeof import('../../server/index.mjs');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function call(server: Server, path: string) {
  const req = Object.assign(Readable.from([]), {
    method: 'GET',
    url: path,
    headers: { host: 'localhost' },
    socket: { remoteAddress: `10.1.0.${Math.floor(Math.random() * 250)}` },
  }) as unknown as IncomingMessage;
  let status = 0;
  let text = '';
  let headers: Record<string, string> = {};
  const res = {
    headersSent: false,
    writeHead(code: number, h: Record<string, string>) {
      status = code;
      headers = h;
      return this;
    },
    setHeader() {},
    end(body?: string) {
      text = body ?? '';
    },
  } as unknown as ServerResponse;
  await server.handleRequest(req, res);
  return { status, body: JSON.parse(text || 'null'), headers };
}

async function serverWith(service: ReturnType<typeof createWeatherService>): Promise<Server> {
  vi.resetModules();
  const server = await import('../../server/index.mjs');
  server.configureWeatherForTest(service);
  return server;
}

const pointsParam = (keys: string[]) => encodeURIComponent(keys.join('|'));

describe('GET /api/weather', () => {
  it("serves only the app's own forecast points", async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const server = await serverWith(createWeatherService({ fetchImpl, log: quiet }));
    for (const query of [
      `kind=forecast&span=near&points=${pointsParam(['40.0000,-105.0000,3000'])}`,
      `kind=point&span=near&points=${pointsParam([SUPPORTED_WEATHER_POINTS.forecast[0]!])}`,
      `kind=forecast&span=soon&points=${pointsParam([SUPPORTED_WEATHER_POINTS.forecast[0]!])}`,
      `kind=__proto__&span=near&points=${pointsParam([SUPPORTED_WEATHER_POINTS.forecast[0]!])}`,
      `kind=forecast&span=near&points=${pointsParam(SUPPORTED_WEATHER_POINTS.forecast.slice(0, 41))}`,
    ]) {
      expect((await call(server, `/api/weather?${query}`)).status).toBe(400);
    }
    expect(state.requests).toBe(0);
  });

  it('answers in order, stamped with when Open-Meteo answered, and lets the CDN hold an all-fresh answer', async () => {
    const { fetchImpl } = stubOpenMeteo();
    const server = await serverWith(createWeatherService({ fetchImpl, log: quiet }));
    const keys = SUPPORTED_WEATHER_POINTS.forecast.slice(0, 3);
    const { status, body, headers } = await call(server, `/api/weather?kind=forecast&span=near&points=${pointsParam(keys)}`);
    expect(status).toBe(200);
    expect(body.results).toHaveLength(3);
    expect(body.results.map((r: { payload: { latitude: number } }) => r.payload.latitude)).toEqual(keys.map((key) => parsePointKey(key)!.lat));
    expect(Number.isFinite(Date.parse(body.results[0].fetchedAt))).toBe(true);
    expect(headers['Cache-Control']).toMatch(/s-maxage=300/);
  });

  it('cuts the outlook from the shared forecast: snowfall only, and no request of its own', async () => {
    const { state, fetchImpl } = stubOpenMeteo();
    const server = await serverWith(createWeatherService({ fetchImpl, log: quiet }));
    const keys = SUPPORTED_WEATHER_POINTS.forecast.slice(0, 2);
    await call(server, `/api/weather?kind=forecast&span=near&points=${pointsParam(keys)}`);
    const { body } = await call(server, `/api/weather?kind=outlook&points=${pointsParam(keys)}`);
    expect(state.requests).toBe(1);
    expect(body.results[0].payload).toEqual({
      daily: { time: ['2026-12-01'], snowfall_sum: [1.2] },
      hourly: { time: ['2026-12-01T00:00'], snowfall: [0.4] },
    });
  });

  it('keeps a degraded answer out of the CDN', async () => {
    const { fetchImpl } = stubOpenMeteo(429);
    const server = await serverWith(createWeatherService({ fetchImpl, log: quiet }));
    const { status, body, headers } = await call(server, `/api/weather?kind=forecast&span=near&points=${pointsParam(SUPPORTED_WEATHER_POINTS.forecast.slice(0, 2))}`);
    expect(status).toBe(200);
    expect(body.results).toEqual([null, null]);
    expect(headers['Cache-Control']).toBe('no-store');
  });
});
