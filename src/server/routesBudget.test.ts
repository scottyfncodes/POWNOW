import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_CITIES } from '../../server/supported.mjs';

/**
 * The Google Routes budget, end to end through the router, with Google stubbed and the clock fixed.
 * No test here reaches Google or a database: every call counted is a call the stub answered.
 */

type Server = typeof import('../../server/index.mjs');
type Store = Awaited<ReturnType<typeof import('../../server/routesStore.mjs')['createMemoryStore']>>;

const DENVER = { lat: 39.7392, lon: -104.9903 };
const toPoint = (key: string) => {
  const [lat, lon] = key.split(',').map(Number) as [number, number];
  return { lat, lon };
};
const DESTINATIONS = SUPPORTED_CITIES.denver!.destinations.slice(0, 6).map(toPoint);
/** 5:30 AM in Denver (MST), Friday 4 December 2026: 4:30 AM Pacific. */
const AT_0530 = Date.parse('2026-12-04T12:30:00Z');
const TODAY = '2026-12-04';
const TOMORROW = '2026-12-05';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

/** A fresh server module: a cold instance, with this environment. */
async function coldInstance(env: Record<string, string> = {}): Promise<Server> {
  vi.resetModules();
  vi.stubEnv('GOOGLE_ROUTES_API_KEY', 'test-key-not-a-real-one');
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return import('../../server/index.mjs');
}

interface GoogleAnswer {
  status: number;
  payload: unknown;
}
const route = (seconds: number): GoogleAnswer => ({ status: 200, payload: { routes: [{ duration: `${seconds}s`, distanceMeters: 120_000 }] } });

/** A Google that counts every call, how many run at once, and answers with `answer`. */
function stubGoogle(answer: (body: { destination: { location: { latLng: { latitude: number } } } }, n: number) => GoogleAnswer = (_, n) => route(5400 + n * 60)) {
  const state = { calls: 0, active: 0, maxActive: 0, bodies: [] as Record<string, any>[] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('routes.googleapis.com')) throw new Error(`unexpected request to ${url}`);
      const body = JSON.parse(String(init?.body));
      state.bodies.push(body);
      state.calls += 1;
      const n = state.calls;
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      state.active -= 1;
      const { status, payload } = answer(body, n);
      return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
    }),
  );
  return state;
}

async function call(server: Server, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const req = Object.assign(Readable.from([]), {
    method,
    url: path,
    headers: { host: 'localhost', 'content-type': 'application/json', ...headers },
    body,
    socket: { remoteAddress: `10.0.0.${Math.floor(Math.random() * 250)}` },
  }) as unknown as IncomingMessage;
  let status = 0;
  let text = '';
  const res = {
    headersSent: false,
    writeHead(code: number) {
      status = code;
      return res;
    },
    setHeader() {},
    end(chunk?: string) {
      text = chunk ?? '';
    },
  } as unknown as ServerResponse;
  await server.handleRequest(req as never, res as never);
  return { status, json: text ? JSON.parse(text) : null };
}

const ranking = (count: number, date = TODAY, origin: { lat: number; lon: number } = DENVER) => ({
  origin,
  date,
  contenders: DESTINATIONS.slice(0, count).map((destination) => ({ destination, timeZone: 'America/Denver' })),
});

/** Fix the clock without faking timers, so the stubbed Google and the deadline still run. */
const at = (ms: number) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(ms);
};

describe('a Today ranking buys live curves for its contenders, and keeps none of them', () => {
  it('a cold instance at 5:30 AM: 3 contenders, 8 calls each (3 departures still ahead plus "now", and 4 back), 24 in all', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const { status, json } = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(status).toBe(200);
    expect(json).toMatchObject({ requested: 3, granted: 3, pool: 'today', failure: null });
    expect(google.calls).toBe(24);
    for (const curve of json.curves) {
      expect(curve.outbound.samples.map((s: { departure: number }) => s.departure)).toEqual([330, 360, 420, 480]);
      expect(curve.return.samples.map((s: { departure: number }) => s.departure)).toEqual([780, 900, 960, 1020]);
    }
  });

  it('caches nothing: the same ranking asked twice is asked of Google twice, and answered with the newer times', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const first = await call(server, 'POST', '/api/contender-curves', ranking(3));
    const second = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(google.calls).toBe(48);
    const minutes = (answer: typeof first) => answer.json.curves[0].outbound.samples.map((s: { durationMinutes: number }) => s.durationMinutes);
    expect(minutes(second)).not.toEqual(minutes(first));
  });

  it('never runs more than eight Google calls at once on one instance', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(google.maxActive).toBeLessThanOrEqual(8);
    expect(google.maxActive).toBeGreaterThan(1);
  });

  it('returns a contender with any failed call without a curve, never half-live, and says why', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const failing = DESTINATIONS[1]!.lat;
    stubGoogle((body, n) => (body.destination.location.latLng.latitude === failing ? { status: 200, payload: {} } : route(5400 + n)));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { json } = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(json.granted).toBe(3);
    expect(json.curves[0]).not.toBeNull();
    expect(json.curves[1]).toBeNull();
    expect(json.curves[2]).not.toBeNull();
    expect(json.failure.upstream.kind).toBe('no_route');
  });
});

describe('Today keeps a refresh reserve, and Plan can never starve it', () => {
  // A small day: 60 calls, 10 of them Plan's, and 20 of Today's 50 held back for refreshes.
  const SMALL = { ROUTES_DAILY_BUDGET: '60', ROUTES_PLAN_BUDGET: '10', ROUTES_TODAY_RESERVE: '20' };

  it('spends down to the reserve on full rankings, then keeps only the leader live, then stops', async () => {
    at(AT_0530);
    const server = await coldInstance(SMALL);
    const google = stubGoogle();
    const granted: number[] = [];
    for (let i = 0; i < 5; i += 1) granted.push((await call(server, 'POST', '/api/contender-curves', ranking(3))).json.granted);
    // 24 for the first full ranking (30 may be spent outside the reserve); then the leader alone, 8 at a time, until 50.
    expect(granted).toEqual([3, 1, 1, 1, 0]);
    expect(google.calls).toBe(48);
    const last = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(last.json.failure.upstream.kind).toBe('daily_budget_reached');
  });

  it('caps Plan at its own pool and leaves Today untouched', async () => {
    at(AT_0530);
    const server = await coldInstance(SMALL);
    const google = stubGoogle();
    const plan1 = await call(server, 'POST', '/api/contender-curves', ranking(3, TOMORROW));
    const plan2 = await call(server, 'POST', '/api/contender-curves', ranking(3, TOMORROW));
    expect(plan1.json).toMatchObject({ pool: 'plan', granted: 1 });
    expect(plan2.json).toMatchObject({ pool: 'plan', granted: 0 });
    expect(google.calls).toBe(8);
    const today = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(today.json).toMatchObject({ pool: 'today', granted: 3 });
    expect(google.calls).toBe(32);
  });
});

describe('one budget across every instance and every rider', () => {
  it('concurrent riders on two cold instances sharing the store never spend past the pool', async () => {
    at(AT_0530);
    const { createMemoryStore } = await import('../../server/routesStore.mjs');
    const shared: Store = createMemoryStore();
    const env = { ROUTES_DAILY_BUDGET: '60', ROUTES_PLAN_BUDGET: '10', ROUTES_TODAY_RESERVE: '20' };
    const a = await coldInstance(env);
    a.configureRoutesForTest({ store: shared });
    const b = await coldInstance(env);
    b.configureRoutesForTest({ store: shared });
    const google = stubGoogle();
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, i) => call(i % 2 ? a : b, 'POST', '/api/contender-curves', ranking(3))),
    );
    expect(answers.every((answer) => answer.status === 200)).toBe(true);
    expect(google.calls).toBeLessThanOrEqual(50);
    expect(google.calls).toBe(answers.reduce((n, answer) => n + answer.json.granted * 8, 0));
    expect((await shared.used('2026-12-04', 'today')).used).toBe(google.calls);
  });

  it('a cold instance honours what others already spent today', async () => {
    at(AT_0530);
    const { createMemoryStore } = await import('../../server/routesStore.mjs');
    const shared: Store = createMemoryStore();
    await shared.reserve('2026-12-04', 'today', 46, { spent: 50, attempts: 55 });
    const cold = await coldInstance({ ROUTES_DAILY_BUDGET: '60', ROUTES_PLAN_BUDGET: '10', ROUTES_TODAY_RESERVE: '20' });
    cold.configureRoutesForTest({ store: shared });
    const google = stubGoogle();
    const { json } = await call(cold, 'POST', '/api/contender-curves', ranking(3));
    expect(json.granted).toBe(0);
    expect(google.calls).toBe(0);
  });
});

describe('GPS starts and what calls may be for', () => {
  it('routes a GPS start from the rider\'s own location, rounded to about a kilometre', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const golden = { lat: 39.75553, lon: -105.22111 };
    const { json } = await call(server, 'POST', '/api/contender-curves', ranking(2, TODAY, golden));
    expect(json.granted).toBe(2);
    expect(google.bodies.every((body) => body.origin.location.latLng.latitude === 39.76 && body.origin.location.latLng.longitude === -105.22)).toBe(true);
  });

  it('refuses, before the budget or Google, anything the app would never ask', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const bad = [
      { ...ranking(1), contenders: [{ destination: { lat: 40.1234, lon: -105.5678 } }] },
      ranking(4),
      { ...ranking(1), contenders: [ranking(1).contenders[0], ranking(1).contenders[0]] },
      ranking(1, '2026-12-03'),
      ranking(1, TODAY, { lat: 51.5, lon: -0.12 }),
    ];
    for (const body of bad) expect((await call(server, 'POST', '/api/contender-curves', body)).status).toBe(400);
    expect((await call(server, 'POST', '/api/route-preview', { origin: DENVER, destination: { lat: 40, lon: -105 } })).status).toBe(400);
    expect(google.calls).toBe(0);
  });

  it('has no unbudgeted routes: the old travel-curve endpoint is gone and the test drive is off in Production', async () => {
    at(AT_0530);
    const google = stubGoogle();
    const production = await coldInstance({ VERCEL: '1', VERCEL_ENV: 'production' });
    expect((await call(production, 'POST', '/api/travel-curve', { ...ranking(1), destination: DESTINATIONS[0], direction: 'outbound' })).status).toBe(404);
    expect((await call(production, 'GET', '/api/test-drive')).status).toBe(404);
    expect(google.calls).toBe(0);
  });
});

describe('when Google refuses, and when the day turns over', () => {
  const quota = { status: 429, payload: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded', details: [{ reason: 'RATE_LIMIT_EXCEEDED' }] } } };

  it('quota exhaustion opens a shared breaker: no more calls until just after midnight Pacific, then traffic resumes', async () => {
    at(AT_0530);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = await coldInstance();
    let refusing = true;
    const google = stubGoogle((_, n) => (refusing ? quota : route(5400 + n)));
    const first = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(first.json.failure.upstream.kind).toBe('quota_exceeded');
    // The first wave of eight came back refused; the rest were never sent.
    expect(google.calls).toBe(8);
    const blocked = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(blocked.json.failure.upstream).toMatchObject({ kind: 'quota_exceeded', circuitOpen: true });
    expect(google.calls).toBe(8);

    // 00:04 Pacific: still closed (quota resets at midnight, the breaker waits five minutes past it).
    refusing = false;
    vi.setSystemTime(Date.parse('2026-12-05T08:04:00Z'));
    expect((await call(server, 'POST', '/api/contender-curves', ranking(3, TOMORROW))).json.granted).toBe(0);
    expect(google.calls).toBe(8);
    // 00:06 Pacific (1:06 AM in Denver, now 5 December): open again, on a fresh day's budget.
    vi.setSystemTime(Date.parse('2026-12-05T08:06:00Z'));
    const resumed = await call(server, 'POST', '/api/contender-curves', ranking(3, TOMORROW));
    expect(resumed.json).toMatchObject({ granted: 3, pool: 'today', failure: null });
  });

  it('starts a fresh budget at midnight Pacific, not at midnight in Denver', async () => {
    const server = await coldInstance({ ROUTES_DAILY_BUDGET: '30', ROUTES_PLAN_BUDGET: '0', ROUTES_TODAY_RESERVE: '0' });
    const google = stubGoogle();
    // 11:40 PM Pacific on the 4th is 12:40 AM on the 5th in Denver: Denver's "today" has turned, Google's day has not.
    at(Date.parse('2026-12-05T07:40:00Z'));
    expect(server.quotaDay()).toBe('2026-12-04');
    expect((await call(server, 'POST', '/api/contender-curves', ranking(3, TOMORROW))).json.granted).toBe(3);
    expect((await call(server, 'POST', '/api/contender-curves', ranking(3, TOMORROW))).json.granted).toBe(0);
    vi.setSystemTime(Date.parse('2026-12-05T08:10:00Z'));
    expect(server.quotaDay()).toBe('2026-12-05');
    expect((await call(server, 'POST', '/api/contender-curves', ranking(3, TOMORROW))).json.granted).toBe(3);
    expect(google.calls).toBe(48);
    expect(new Date(server.nextQuotaResetMs(Date.parse('2026-12-05T07:40:00Z'))).toISOString()).toBe('2026-12-05T08:00:00.000Z');
  });
});

describe('failing closed', () => {
  it('spends nothing when the shared store fails, and never falls back to unmetered calls', async () => {
    at(AT_0530);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = await coldInstance();
    const down = new Error('connect ECONNREFUSED');
    const broken = {
      shared: true,
      reserve: async () => { throw down; },
      settle: async () => { throw down; },
      used: async () => { throw down; },
      getBreaker: async () => { throw down; },
      setBreaker: async () => { throw down; },
      getFlag: async () => { throw down; },
      setFlag: async () => { throw down; },
      clearFlag: async () => { throw down; },
      acquireLease: async () => { throw down; },
    };
    server.configureRoutesForTest({ store: broken as never });
    const google = stubGoogle();
    const contenders = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(contenders.status).toBe(200);
    expect(contenders.json).toMatchObject({ granted: 0 });
    expect(contenders.json.failure.upstream.kind).toBe('budget_unverifiable');
    const preview = await call(server, 'POST', '/api/route-preview', { origin: DENVER, destination: DESTINATIONS[0] });
    expect(preview.status).toBe(503);
    expect(google.calls).toBe(0);
  });

  it('spends nothing on Vercel without a database: a per-instance budget would be no ceiling', async () => {
    at(AT_0530);
    const server = await coldInstance({ VERCEL: '1', VERCEL_ENV: 'production', POWNOW_DATABASE_URL: '', DATABASE_URL: '' });
    const google = stubGoogle();
    const { json } = await call(server, 'POST', '/api/contender-curves', ranking(3));
    expect(json.failure.upstream.kind).toBe('budget_unverifiable');
    expect(google.calls).toBe(0);
  });

  it('gives Preview no budget at all, whatever its variables say', async () => {
    at(AT_0530);
    const server = await coldInstance();
    expect(server.routesConfigFromEnv({ VERCEL: '1', VERCEL_ENV: 'preview', ROUTES_DAILY_BUDGET: '999' }).budget).toEqual({ today: 0, plan: 0 });
    expect(server.routesConfigFromEnv({ VERCEL: '1' }).budget).toEqual({ today: 0, plan: 0 });
    const preview = await coldInstance({ VERCEL: '1', VERCEL_ENV: 'preview', ROUTES_DAILY_BUDGET: '999' });
    const { createMemoryStore } = await import('../../server/routesStore.mjs');
    // Even with a working shared store, Preview spends nothing.
    preview.configureRoutesForTest({ store: { ...createMemoryStore(), shared: true } as never });
    const google = stubGoogle();
    const { json } = await call(preview, 'POST', '/api/contender-curves', ranking(3));
    expect(json.granted).toBe(0);
    expect(google.calls).toBe(0);
  });

  it('defaults to 190 a day: 150 for Today with 48 held for refreshes, 40 for Plan', async () => {
    const server = await coldInstance();
    const config = server.routesConfigFromEnv({ VERCEL: '1', VERCEL_ENV: 'production' });
    expect(config.budget).toEqual({ today: 150, plan: 40 });
    expect(config.todayReserve).toBe(48);
    expect(config.attempts.today).toBeGreaterThanOrEqual(150);
    expect(server.routesConfigFromEnv({ VERCEL: '1', VERCEL_ENV: 'production', ROUTES_DAILY_BUDGET: '400', ROUTES_PLAN_BUDGET: '100' }).budget).toEqual({ today: 300, plan: 100 });
  });
});

describe('the health report', () => {
  it('says only that it is alive, unless asked with the operations token', async () => {
    const server = await coldInstance({ POWNOW_OPS_TOKEN: 'ops-token-for-tests' });
    const open = await call(server, 'GET', '/api/health');
    expect(open.json).toEqual({ ok: true });
    const wrong = await call(server, 'GET', '/api/health', undefined, { authorization: 'Bearer nope' });
    expect(wrong.json).toEqual({ ok: true });
    const ops = await call(server, 'GET', '/api/health', undefined, { authorization: 'Bearer ops-token-for-tests' });
    expect(ops.json.googleRoutes).toMatchObject({ dailyBudget: 190, todayReserve: 48, pools: { today: { limit: 150 }, plan: { limit: 40 } } });
    const noToken = await coldInstance();
    expect((await call(noToken, 'GET', '/api/health', undefined, { authorization: 'Bearer ' })).json).toEqual({ ok: true });
  });
});

describe('the shared Neon store', () => {
  /** A stand-in for Neon's SQL function: budget rows by (day, pool), flag rows by key, every statement recorded. */
  function fakeSql() {
    const budget = new Map<string, { used: number; attempts: number }>();
    const flags = new Map<string, unknown>();
    const queries: { text: string; params: unknown[] }[] = [];
    const sql = {
      query: vi.fn(async (text: string, params: unknown[] = []) => {
        queries.push({ text, params });
        if (text.startsWith('INSERT INTO routes_budget')) {
          const [day, pool, n, spent, attempts] = params as [string, string, number, number, number];
          const row = budget.get(`${day}|${pool}`) ?? { used: 0, attempts: 0 };
          if (budget.has(`${day}|${pool}`) && (row.used + n > spent || row.attempts + n > attempts)) return [];
          const next = { used: row.used + n, attempts: row.attempts + n };
          budget.set(`${day}|${pool}`, next);
          return [{ ...next }];
        }
        if (text.startsWith('UPDATE routes_budget')) {
          const [day, pool, unsent, refund] = params as [string, string, number, number];
          const row = budget.get(`${day}|${pool}`);
          if (row) budget.set(`${day}|${pool}`, { used: Math.max(0, row.used - unsent - refund), attempts: Math.max(0, row.attempts - unsent) });
          return [];
        }
        if (text.startsWith('SELECT used')) {
          const row = budget.get(`${params[0]}|${params[1]}`);
          return row ? [{ ...row }] : [];
        }
        if (text.startsWith('INSERT INTO routes_cache') && text.includes('WHERE routes_cache.expires_at <= now()')) {
          if (flags.has(params[0] as string)) return [];
          flags.set(params[0] as string, { lease: true });
          return [{ key: params[0] }];
        }
        if (text.startsWith('INSERT INTO routes_cache')) {
          flags.set(params[0] as string, typeof params[1] === 'string' ? JSON.parse(params[1]) : params[1]);
          return [];
        }
        if (text.startsWith('SELECT value')) return flags.has(params[0] as string) ? [{ value: flags.get(params[0] as string), expires_at: '2099-01-01T00:00:00Z' }] : [];
        if (text.startsWith('DELETE FROM routes_cache WHERE key = $1')) {
          flags.delete(params[0] as string);
          return [];
        }
        return [];
      }),
    };
    return { sql, budget, flags, queries };
  }

  it('changes no schema at runtime, reserves both counts in one statement, and stores no route data', async () => {
    const { createNeonStore } = await import('../../server/routesStore.mjs');
    const { sql, budget, queries } = fakeSql();
    budget.set('2026-11-16|production:today', { used: 95, attempts: 95 });
    const store = createNeonStore('postgres://unused', { sql: sql as never, scope: 'production' });
    expect(await store.reserve('2026-11-16', 'today', 4, { spent: 100, attempts: 120 })).toEqual({ ok: true, used: 99, attempts: 99 });
    expect(await store.reserve('2026-11-16', 'today', 4, { spent: 100, attempts: 120 })).toEqual({ ok: false, used: 99, attempts: 99 });
    await store.getBreaker();
    await store.settle('2026-11-16', 'today', { unsent: 1 });
    expect(queries.filter((q) => /^\s*(CREATE|ALTER|DROP|DO)/i.test(q.text))).toEqual([]);
    expect(queries.find((q) => q.text.startsWith('INSERT INTO routes_budget'))!.text).toMatch(
      /ON CONFLICT \(day, pool\)[\s\S]*WHERE routes_budget\.used \+ EXCLUDED\.used <= \$4 AND routes_budget\.attempts \+ EXCLUDED\.attempts <= \$5/,
    );
    expect('getSamples' in store || 'putSample' in store).toBe(false);
  });

  it('a call never sent gives back both counts; a refunded call gives back only the spend', async () => {
    const { createNeonStore } = await import('../../server/routesStore.mjs');
    const { sql, budget } = fakeSql();
    budget.set('2026-11-16|production:plan', { used: 10, attempts: 10 });
    const store = createNeonStore('postgres://unused', { sql: sql as never, scope: 'production' });
    await store.settle('2026-11-16', 'plan', { unsent: 2, refund: 3 });
    expect(budget.get('2026-11-16|production:plan')).toEqual({ used: 5, attempts: 8 });
  });

  it('Production and Preview never see, spend or reset each other\'s counters or breaker', async () => {
    const { createNeonStore } = await import('../../server/routesStore.mjs');
    const { sql, budget } = fakeSql();
    const production = createNeonStore('postgres://unused', { sql: sql as never, scope: 'production' });
    const preview = createNeonStore('postgres://unused', { sql: sql as never, scope: 'preview' });
    await production.reserve('2026-11-16', 'today', 24, { spent: 150, attempts: 165 });
    await preview.reserve('2026-11-16', 'today', 10, { spent: 150, attempts: 165 });
    await preview.settle('2026-11-16', 'today', { unsent: 10 });
    expect(await production.used('2026-11-16', 'today')).toEqual({ used: 24, attempts: 24 });
    expect(await preview.used('2026-11-16', 'today')).toEqual({ used: 0, attempts: 0 });
    expect([...budget.keys()].sort()).toEqual(['2026-11-16|preview:today', '2026-11-16|production:today']);
  });

  it('gives a recovery-probe lease to exactly one caller per environment, in one atomic statement', async () => {
    const { createNeonStore } = await import('../../server/routesStore.mjs');
    const { sql, queries } = fakeSql();
    const production = createNeonStore('postgres://unused', { sql: sql as never, scope: 'production' });
    const preview = createNeonStore('postgres://unused', { sql: sql as never, scope: 'preview' });
    expect(await production.acquireLease('__probe', 60_000)).toBe(true);
    expect(await production.acquireLease('__probe', 60_000)).toBe(false);
    expect(await preview.acquireLease('__probe', 60_000)).toBe(true);
    await production.clearFlag('__probe');
    expect(await production.acquireLease('__probe', 60_000)).toBe(true);
    expect(queries.find((q) => q.text.includes('WHERE routes_cache.expires_at <= now()'))!.text).toMatch(
      /^INSERT INTO routes_cache[\s\S]*ON CONFLICT \(key\) DO UPDATE[\s\S]*WHERE routes_cache\.expires_at <= now\(\)[\s\S]*RETURNING key$/,
    );
  });

  it('refuses to build a shared store with no environment to file its rows under', async () => {
    const { createNeonStore } = await import('../../server/routesStore.mjs');
    const { sql } = fakeSql();
    expect(() => createNeonStore('postgres://unused', { sql: sql as never } as never)).toThrow(/scope/);
  });

  it('the migration is idempotent and only alters a table whose column is actually missing', async () => {
    const { SCHEMA_STATEMENTS, migrate } = await import('../../server/schema.mjs');
    const ran: string[] = [];
    await migrate({ query: async (text: string) => void ran.push(text) });
    expect(ran).toEqual(SCHEMA_STATEMENTS);
    expect(ran.filter((text) => text.startsWith('CREATE TABLE')).every((text) => text.startsWith('CREATE TABLE IF NOT EXISTS'))).toBe(true);
  });
});
