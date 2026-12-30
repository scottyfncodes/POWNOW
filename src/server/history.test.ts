import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configHash,
  forecastSnapshot,
  HISTORY_JOBS,
  HOURLY_HISTORY_HOURS,
  historyAllowed,
  historyCaller,
  runHistoryJob,
  runObservationJob,
  snotelToday,
} from '../../server/history.mjs';
import { createInternalFetch, INTERNAL_CALLER, INTERNAL_ORIGIN } from '../../server/internalFetch.mjs';
import { SNOTEL_HISTORY_STATIONS } from '../../server/supported.mjs';

/**
 * The historical record (server/history.mjs). The SQL itself was exercised
 * against PostgreSQL while it was written; these pin down what the jobs hand
 * the store: forecast hours from issuance on, missing values kept missing,
 * partial failures recorded rather than fatal, and who may run a job.
 */

const ISSUED = Date.parse('2026-12-05T18:39:54Z');

/** An Open-Meteo forecast answer in Denver time (UTC-7): two past days, then 2026-12-05 to 12-08, hourly. */
function payload({ gapAt }: { gapAt?: string } = {}) {
  const time: string[] = [];
  for (let day = 3; day <= 8; day += 1) {
    for (let hour = 0; hour < 24; hour += 1) time.push(`2026-12-0${day}T${String(hour).padStart(2, '0')}:00`);
  }
  const constant = (value: number) => time.map((t) => (t === gapAt ? null : value));
  return {
    latitude: 39.6,
    longitude: -106.35,
    elevation: 3170,
    timezone: 'America/Denver',
    utc_offset_seconds: -25200,
    hourly: {
      time,
      precipitation: constant(0.5),
      snowfall: constant(0.35),
      temperature_2m: constant(-6),
      windspeed_10m: constant(20),
      windgusts_10m: constant(40),
      cloudcover: constant(80),
      visibility: constant(5000),
      freezinglevel_height: constant(1800),
      precipitation_probability: constant(60),
    },
  };
}

describe('forecast snapshots', () => {
  const KEY = '39.6000,-106.3500,3170';

  it('keeps only the forecast: hours from the first whole hour after it was issued, in the point’s own days', () => {
    const row = forecastSnapshot(KEY, 'near', { payload: payload(), fetchedAt: ISSUED }, ['vail'])!;
    expect(row.issuedAt).toBe('2026-12-05T18:39:54.000Z');
    // 18:39:54Z is 11:39 in Denver; the first whole hour after it is 12:00 local, 19:00Z.
    expect(row.hourlyStart).toBe('2026-12-05T19:00:00.000Z');
    expect(row.precipitationMm).toHaveLength(HOURLY_HISTORY_HOURS);
    expect(row.daily.map((day) => [day.date, day.leadDays, day.hours])).toEqual([
      ['2026-12-05', 0, 12],
      ['2026-12-06', 1, 24],
      ['2026-12-07', 2, 24],
      ['2026-12-08', 3, 24],
    ]);
    expect(row.daily[1]).toMatchObject({ precipMm: 12, snowfallCm: 8.4, tempMinC: -6, gustMaxKmh: 40 });
    expect(row).toMatchObject({ source: 'open-meteo', model: 'best_match', mountainIds: ['vail'], elevationM: 3170 });
  });

  it('never counts a missing hour as no precipitation: that day’s total is null, the rest still add up', () => {
    const row = forecastSnapshot(KEY, 'near', { payload: payload({ gapAt: '2026-12-06T05:00' }), fetchedAt: ISSUED }, ['vail'])!;
    expect(row.daily[1]).toMatchObject({ date: '2026-12-06', precipMm: null, snowfallCm: null, tempMinC: -6 });
    expect(row.daily[2]!.precipMm).toBe(12);
    expect(row.precipitationMm).toContain(null);
    expect(row.precipitationMm).not.toContain(0);
  });

  it('keeps daily totals only for the far span', () => {
    const row = forecastSnapshot(KEY, 'far', { payload: payload(), fetchedAt: ISSUED }, ['vail'])!;
    expect(row.hourlyStart).toBeNull();
    expect(row.precipitationMm).toBeNull();
    expect(row.daily).toHaveLength(4);
  });

  it('records nothing from a payload it cannot read', () => {
    expect(forecastSnapshot(KEY, 'near', { payload: { hourly: {} }, fetchedAt: ISSUED }, [])).toBeNull();
    expect(forecastSnapshot('not a key', 'near', { payload: payload(), fetchedAt: ISSUED }, [])).toBeNull();
  });
});

function fakeStore() {
  return {
    startRun: vi.fn(async () => 7),
    finishRun: vi.fn(async () => undefined),
    latestRuns: vi.fn(async () => []),
    insertForecasts: vi.fn(async (rows: unknown[]) => rows.length),
    upsertStations: vi.fn(async () => undefined),
    insertObservations: vi.fn(async (rows: unknown[]) => rows.length),
    upsertEngineConfig: vi.fn(async () => undefined),
    insertRecommendations: vi.fn(async (rows: unknown[]) => rows.length),
    insertCorridorTimes: vi.fn(async (rows: unknown[], _run: { runId: number; fetchedAt: string }) => rows.length),
  };
}

const TRIPLETS = Object.keys(SNOTEL_HISTORY_STATIONS);

function fakeSnotel({ failBatchWith }: { failBatchWith?: string } = {}) {
  return {
    stationsFor: vi.fn(async (triplets: string[]) =>
      new Map(
        triplets.map((triplet) => [
          triplet,
          triplet === TRIPLETS[1]
            ? null
            : { name: triplet === TRIPLETS[0] ? 'Someone Else' : SNOTEL_HISTORY_STATIONS[triplet]!.expectedName, elevation: 9000, latitude: 39, longitude: -106, dataTimeZone: -8 },
        ]),
      ),
    ),
    daily: vi.fn(async (batch: string[], _options?: { beginDate: string; endDate: string; flags: boolean }) => {
      if (failBatchWith && batch.includes(failBatchWith)) throw new Error('NRCS SNOTEL (data) did not answer within 10000 ms.');
      return Object.fromEntries(
        batch.map((triplet) => [
          triplet,
          [
            { elementCode: 'SNWD', date: '2026-12-04', value: 31, qcFlag: 'V', qaFlag: 'P' },
            { elementCode: 'SNWD', date: '2026-12-05', value: null, qcFlag: null, qaFlag: null },
          ],
        ]),
      );
    }),
  };
}

describe('observations', () => {
  const NOW = Date.parse('2026-12-05T15:20:00Z');

  it('uses SNOTEL’s own UTC-8 day', () => {
    expect(snotelToday(Date.parse('2026-12-06T07:59:00Z'))).toBe('2026-12-05');
    expect(snotelToday(Date.parse('2026-12-06T08:00:00Z'))).toBe('2026-12-06');
  });

  it('records every value with its flags, keeps a missing value null, and reports identity problems', async () => {
    const store = fakeStore();
    const snotel = fakeSnotel();
    const outcome = await runObservationJob({ snotel, store, runId: 7, nowMs: NOW });
    const rows = store.insertObservations.mock.calls[0]![0] as { value: number | null; unit: string; qcFlag: string | null }[];
    expect(rows).toHaveLength(TRIPLETS.length * 2);
    expect(rows.filter((row) => row.value === null)).toHaveLength(TRIPLETS.length);
    expect(rows.some((row) => row.value === 0)).toBe(false);
    expect(rows[0]).toMatchObject({ value: 31, unit: 'in', qcFlag: 'V' });
    expect(snotel.daily.mock.calls[0]![1]).toMatchObject({ beginDate: '2026-11-28', endDate: '2026-12-05', flags: true });
    expect(outcome.counts).toMatchObject({ stations: TRIPLETS.length, stationsChecked: TRIPLETS.length - 1, nullValues: TRIPLETS.length });
    expect(outcome.errors.map((error) => error.error)).toEqual([
      expect.stringContaining('names this station "Someone Else"'),
      expect.stringContaining('metadata unavailable'),
    ]);
    expect(outcome.failed).toBe(false);
  });

  it('writes the stations NRCS answered for when one batch fails', async () => {
    const store = fakeStore();
    const outcome = await runObservationJob({ snotel: fakeSnotel({ failBatchWith: TRIPLETS[0] }), store, runId: 7, nowMs: NOW });
    expect(outcome.counts.failedBatches).toBe(1);
    expect(outcome.failed).toBe(false);
    expect((store.insertObservations.mock.calls[0]![0] as unknown[]).length).toBeGreaterThan(0);
  });
});

describe('running a job', () => {
  const deps = (overrides: Record<string, unknown> = {}) => ({
    trigger: 'cron',
    deployment: 'git:abc',
    store: fakeStore(),
    weather: { get: vi.fn(async (_kind: string, _span: string, points: unknown[]) => points.map(() => ({ payload: payload(), fetchedAt: ISSUED }))) },
    snotel: fakeSnotel(),
    loadEngine: vi.fn(),
    apiBaseUrl: INTERNAL_ORIGIN,
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => ISSUED + 60_000,
    ...overrides,
  });

  it('records an ok run with its counts', async () => {
    const d = deps();
    const run = await runHistoryJob('forecasts-near', d);
    expect(run).toMatchObject({ runId: 7, status: 'ok', counts: { points: 68, snapshots: 68, inserted: 68, missing: 0 } });
    expect(d.store.finishRun).toHaveBeenCalledWith(7, 'ok', expect.objectContaining({ inserted: 68 }), []);
    expect(d.log.log).toHaveBeenCalledWith(expect.stringContaining('[history] forecasts-near run 7 ok'));
  });

  it('a point with no forecast makes the run partial, not failed, and names the point', async () => {
    const d = deps({
      weather: { get: async (_k: string, _s: string, points: unknown[]) => points.map((_, i) => (i === 0 ? null : { payload: payload(), fetchedAt: ISSUED })) },
    });
    const run = await runHistoryJob('forecasts-near', d);
    expect(run.status).toBe('partial');
    expect(run.counts).toMatchObject({ snapshots: 67, missing: 1 });
    expect(run.errors[0]).toMatchObject({ point: expect.any(String) });
  });

  it('never throws: an engine that cannot load is a failed run on the record', async () => {
    const d = deps({ loadEngine: async () => Promise.reject(new Error('Cannot find module history-engine.mjs')) });
    const run = await runHistoryJob('recommendations', d);
    expect(run.status).toBe('failed');
    expect(d.store.finishRun).toHaveBeenCalledWith(7, 'failed', expect.any(Object), [{ error: 'Cannot find module history-engine.mjs' }]);
  });

  it('stores the engine configuration once, under a hash that ignores key order', async () => {
    const config = { weights: { snow: 1.8, wind: 0.7 }, optimizer: { a: 1 }, preferences: {} };
    const engine = { snapshotRecommendations: vi.fn(async () => ({ config, rows: [{ contenders: [{}, {}] }], failures: [] })) };
    const d = deps({ loadEngine: async () => engine });
    const run = await runHistoryJob('recommendations', d);
    expect(engine.snapshotRecommendations).toHaveBeenCalledWith({ apiBaseUrl: INTERNAL_ORIGIN, nowMs: ISSUED + 60_000 });
    expect(run).toMatchObject({ status: 'ok', counts: { snapshots: 1, contenders: 2 } });
    expect(configHash({ preferences: {}, optimizer: { a: 1 }, weights: { wind: 0.7, snow: 1.8 } })).toBe(configHash(config));
    expect(configHash({ ...config, weights: { snow: 1.9, wind: 0.7 } })).not.toBe(configHash(config));
    expect(d.store.upsertEngineConfig).toHaveBeenCalledWith({ hash: configHash(config), engineVersion: 'git:abc', config });
  });

  it('has exactly the five scheduled jobs', () => {
    expect(HISTORY_JOBS).toEqual(['forecasts-near', 'forecasts-far', 'observations', 'recommendations', 'corridor-times']);
  });

  it('records CDOT times by stretch and direction, on the modelled highway only', async () => {
    const segment = { id: 'a', name: 'Vail to C-470', route: 'I-70E', fromMarker: 177, toMarker: 259.8, minutes: 82, updatedAt: '2026-12-05T18:38:00Z' };
    const travelTimes = async () => ({
      checkedAt: '2026-12-05T18:39:00Z',
      segments: [
        segment,
        { ...segment, id: 'b', name: 'C-470 to Vail', route: 'I-70W', fromMarker: 260, toMarker: 177 },
        { ...segment, id: 'c', name: 'I-70 to CO-119', route: 'I-25N', fromMarker: 214, toMarker: 240 },
        { ...segment, id: 'd', name: 'Powhatan to I-225', route: 'I-70W', fromMarker: 291, toMarker: 282 },
      ],
    });
    const d = deps({ travelTimes });
    const run = await runHistoryJob('corridor-times', d);
    expect(run).toMatchObject({ status: 'ok', counts: { published: 4, onCorridor: 2, inserted: 2 } });
    const rows = d.store.insertCorridorTimes.mock.calls[0]![0] as { id: string; direction: string; corridorId: string }[];
    expect(rows.map((row) => [row.id, row.direction, row.corridorId])).toEqual([['a', 'ascending', 'i70-mountain'], ['b', 'descending', 'i70-mountain']]);
  });
});

describe('who may run a job', () => {
  const req = (authorization?: string) => ({ headers: authorization ? { authorization } : {} });
  const secrets = { cronSecret: 'cron-secret-value', opsToken: 'ops-token-value' };

  it('Vercel’s scheduler with the cron secret, or a person with the ops token; nobody else', () => {
    expect(historyCaller(req('Bearer cron-secret-value'), secrets)).toBe('cron');
    expect(historyCaller(req('Bearer ops-token-value'), secrets)).toBe('manual');
    expect(historyCaller(req('Bearer cron-secret-valuX'), secrets)).toBeNull();
    expect(historyCaller(req(), secrets)).toBeNull();
    expect(historyCaller(req('Bearer '), { cronSecret: '', opsToken: '' })).toBeNull();
  });

  it('only Production writes history on Vercel: Preview shares the database', () => {
    expect(historyAllowed({ serverless: true, runtimeEnv: 'production' })).toBe(true);
    expect(historyAllowed({ serverless: true, runtimeEnv: 'preview' })).toBe(false);
    expect(historyAllowed({ serverless: true, runtimeEnv: null })).toBe(false);
    expect(historyAllowed({ serverless: false, runtimeEnv: 'development' })).toBe(true);
  });
});

describe('the in-process proxy fetch the engine uses', () => {
  it('hands internal URLs to the router, marked as internal, and returns its answer', async () => {
    const handle = vi.fn(async (req: Record<string | symbol, unknown>, res: { writeHead: (s: number, h: object) => void; end: (b: string) => void }) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ path: req.url, internal: req[INTERNAL_CALLER] }));
    });
    const baseFetch = vi.fn();
    const internalFetch = createInternalFetch({ handle, baseFetch });
    const response = await internalFetch(`${INTERNAL_ORIGIN}/api/snotel?stations=1%3ACO%3ASNTL&days=8`);
    expect(await response.json()).toEqual({ path: '/api/snotel?stations=1%3ACO%3ASNTL&days=8', internal: true });
    expect(baseFetch).not.toHaveBeenCalled();
  });

  it('sends everything else to the network, identifying itself to api.weather.gov', async () => {
    const baseFetch = vi.fn(async () => new Response('{}'));
    const internalFetch = createInternalFetch({ handle: vi.fn(), baseFetch });
    await internalFetch('https://api.weather.gov/alerts/active?point=39.6,-106.3');
    await internalFetch('https://example.org/x', { headers: { Accept: 'text/html' } });
    const [, nwsInit] = baseFetch.mock.calls[0] as unknown as [string, { headers: Headers }];
    expect(nwsInit.headers.get('User-Agent')).toMatch(/^POWNOW history/);
    expect(baseFetch.mock.calls[1]).toEqual(['https://example.org/x', { headers: { Accept: 'text/html' } }]);
  });
});

describe('GET /api/cron/<job>', () => {
  afterEach(() => vi.resetModules());

  async function call(job: string, { authorization, runtimeEnv = 'production', store = fakeStore() as unknown }: { authorization?: string; runtimeEnv?: string; store?: unknown } = {}) {
    vi.resetModules();
    const server = await import('../../server/index.mjs');
    const config = server.routesConfigFromEnv({ VERCEL: '1', VERCEL_ENV: runtimeEnv, POWNOW_OPS_TOKEN: 'ops-token-value' });
    server.configureRoutesForTest({ config });
    server.configureHistoryForTest(store);
    let status = 0;
    let text = '';
    const res = {
      headersSent: false,
      writeHead(code: number) {
        status = code;
        return res;
      },
      end(chunk?: string) {
        text = chunk ?? '';
      },
    };
    const req = { method: 'GET', url: `/api/cron/${job}`, headers: authorization ? { authorization } : {} };
    await server.handleHistoryCron(req as never, res as never, { job, loadEngine: async () => ({}), apiBaseUrl: INTERNAL_ORIGIN });
    return { status, body: JSON.parse(text) };
  }

  it('refuses a request without the cron secret or ops token', async () => {
    expect((await call('observations')).status).toBe(401);
    expect((await call('observations', { authorization: 'Bearer nope' })).status).toBe(401);
  });

  it('leaves CDOT travel times unrecorded, and touches no database, until they are switched on', async () => {
    const store = fakeStore();
    const { status, body } = await call('corridor-times', { authorization: 'Bearer ops-token-value', store });
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'off' });
    expect(store.startRun).not.toHaveBeenCalled();
    const { corridorHistoryEnabled } = await import('../../server/index.mjs');
    expect(corridorHistoryEnabled({ CORRIDOR_HISTORY_ENABLED: 'true', COTRIP_API_KEY: 'k' })).toBe(true);
    for (const value of [undefined, '', '1', 'false', 'TRUE ']) expect(corridorHistoryEnabled({ CORRIDOR_HISTORY_ENABLED: value, COTRIP_API_KEY: 'k' })).toBe(false);
  });

  it('refuses to write from Preview, which shares Production’s database', async () => {
    const { status, body } = await call('observations', { authorization: 'Bearer ops-token-value', runtimeEnv: 'preview' });
    expect(status).toBe(403);
    expect(body.error).toMatch(/Only Production/);
  });

  it('names the jobs it knows when asked for another', async () => {
    const { status, body } = await call('everything', { authorization: 'Bearer ops-token-value' });
    expect(status).toBe(404);
    expect(body.error).toContain('forecasts-near');
  });

  it('answers 502 for a failed run, so the cron dashboard shows it as a failure', async () => {
    const { status, body } = await call('recommendations', { authorization: 'Bearer ops-token-value' });
    expect(status).toBe(502);
    expect(body).toMatchObject({ job: 'recommendations', status: 'failed', runId: 7 });
  });

  it('answers 503 when the run cannot even be recorded', async () => {
    const store = { ...fakeStore(), startRun: async () => Promise.reject(new Error('connection refused')) };
    expect((await call('observations', { authorization: 'Bearer ops-token-value', store })).status).toBe(503);
  });
});
