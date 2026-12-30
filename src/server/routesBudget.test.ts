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
  const state = { calls: 0, active: 0, maxActive: 0, bodies: [] as Record<string, any>[], secondOpinions: 0 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('https://maps.googleapis.com/maps/api/geocode/')) {
        return new Response(JSON.stringify({ status: 'REQUEST_DENIED', error_message: `This API project is not authorized. ${new URL(url).searchParams.get('key')}` }));
      }
      if (!String(url).includes('routes.googleapis.com')) throw new Error(`unexpected request to ${url}`);
      const body = JSON.parse(String(init?.body));
      if (body.routingPreference === 'TRAFFIC_UNAWARE') {
        state.secondOpinions += 1;
        const { status, payload } = answer(body, 0);
        return new Response(JSON.stringify(payload), { status });
      }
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

/** Every route-direction of one ranking: out and back for the first `count` mountains. */
const ranking = (count: number, date = TODAY, origin: { lat: number; lon: number } = DENVER) => ({
  date,
  routes: DESTINATIONS.slice(0, count).flatMap((destination) =>
    (['outbound', 'return'] as const).map((direction) => ({ origin, destination, direction, timeZone: 'America/Denver' })),
  ),
});
/** What a ranking costs: one Google call per planned departure, summed over its route-directions. */
const cost = (server: Server, body: ReturnType<typeof ranking>, nowMs: number) =>
  server.planTravelCurves(body.date, body.routes, nowMs).reduce((n, plan) => n + plan.length, 0);

/** Fix the clock without faking timers, so the stubbed Google and the deadline still run. */
const at = (ms: number) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(ms);
};

describe('a ranking buys live curves for every mountain at once, and keeps none of them', () => {
  it('a cold instance at 5:30 AM: one call per departure still ahead, plus "now", and every return departure', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const body = ranking(3);
    const { status, json } = await call(server, 'POST', '/api/travel-curves', body);
    expect(status).toBe(200);
    expect(json.curves).toHaveLength(6);
    // Out: 5:30 is the first grid point not yet past (4:00 to 5:00 are dropped; a "now" sample anchors it). Back: all 11.
    expect(json.curves[0].samples.map((s: { departure: number }) => s.departure)).toEqual([330, 360, 390, 420, 450, 480]);
    expect(json.curves[0].truncatedToNow).toBe(true);
    expect(json.curves[1].samples).toHaveLength(11);
    expect(cost(server, body, AT_0530)).toBe(51);
    expect(google.calls).toBe(51);
  });

  it('caches nothing: the same ranking asked twice is asked of Google twice, and answered with the newer times', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const first = await call(server, 'POST', '/api/travel-curves', ranking(2));
    const second = await call(server, 'POST', '/api/travel-curves', ranking(2));
    expect(google.calls).toBe(68);
    const minutes = (answer: typeof first) => answer.json.curves[0].samples.map((s: { durationMinutes: number }) => s.durationMinutes);
    expect(minutes(second)).not.toEqual(minutes(first));
  });

  it('never runs more than sixteen Google calls at once on one instance', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    await call(server, 'POST', '/api/travel-curves', ranking(3));
    expect(google.maxActive).toBeLessThanOrEqual(16);
    expect(google.maxActive).toBeGreaterThan(1);
  });

  it('returns no curve at all when any call fails, so no mountain is ranked on live traffic against one without', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const failing = DESTINATIONS[1]!.lat;
    stubGoogle((body, n) => (body.destination.location.latLng.latitude === failing ? { status: 200, payload: {} } : route(5400 + n)));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { status, json } = await call(server, 'POST', '/api/travel-curves', ranking(3));
    expect(status).toBe(502);
    expect(json.curves).toBeUndefined();
    expect(json.upstream.kind).toBe('no_route');
  });
});

describe('the daily budget is spent whole rankings at a time, and Plan can never starve Today', () => {
  // A small day: 60 calls, 10 of them Plan's, 50 Today's.
  const SMALL = { ROUTES_DAILY_BUDGET: '60', ROUTES_PLAN_BUDGET: '10' };

  it('refuses a ranking the pool cannot cover whole, without making a single call', async () => {
    at(AT_0530);
    const server = await coldInstance(SMALL);
    const google = stubGoogle();
    // Three mountains cost 51: more than 50, so nothing is bought, not the 50 that would fit.
    const tooBig = await call(server, 'POST', '/api/travel-curves', ranking(3));
    expect(tooBig.status).toBe(503);
    expect(tooBig.json).toMatchObject({ calls: 51, upstream: { kind: 'daily_budget_reached', pool: 'today' } });
    expect(google.calls).toBe(0);
    // Two cost 34 and fit; a second pair would make 68, so it is refused whole.
    expect((await call(server, 'POST', '/api/travel-curves', ranking(2))).status).toBe(200);
    expect((await call(server, 'POST', '/api/travel-curves', ranking(2))).status).toBe(503);
    expect(google.calls).toBe(34);
  });

  it('caps Plan at its own pool and leaves Today untouched', async () => {
    at(AT_0530);
    const server = await coldInstance({ ROUTES_DAILY_BUDGET: '100', ROUTES_PLAN_BUDGET: '40' });
    const google = stubGoogle();
    // A future day samples every departure: 9 out and 11 back, 20 a mountain.
    const plan1 = await call(server, 'POST', '/api/travel-curves', ranking(2, TOMORROW));
    const plan2 = await call(server, 'POST', '/api/travel-curves', ranking(1, TOMORROW));
    expect(plan1.status).toBe(200);
    expect(plan2.json.upstream).toMatchObject({ kind: 'daily_budget_reached', pool: 'plan' });
    expect(google.calls).toBe(40);
    const today = await call(server, 'POST', '/api/travel-curves', ranking(3));
    expect(today.status).toBe(200);
    expect(google.calls).toBe(91);
  });
});

describe('one budget across every instance and every rider', () => {
  it('concurrent riders on two cold instances sharing the store never spend past the pool', async () => {
    at(AT_0530);
    const { createMemoryStore } = await import('../../server/routesStore.mjs');
    const shared: Store = createMemoryStore();
    const env = { ROUTES_DAILY_BUDGET: '60', ROUTES_PLAN_BUDGET: '10' };
    const a = await coldInstance(env);
    a.configureRoutesForTest({ store: shared });
    const b = await coldInstance(env);
    b.configureRoutesForTest({ store: shared });
    const google = stubGoogle();
    const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => call(i % 2 ? a : b, 'POST', '/api/travel-curves', ranking(1))));
    // 17 calls a ranking against 50: exactly two are bought, whoever asks first.
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(2);
    expect(google.calls).toBe(34);
    expect((await shared.used('2026-12-04', 'today')).used).toBe(34);
  });

  it('a cold instance honours what others already spent today', async () => {
    at(AT_0530);
    const { createMemoryStore } = await import('../../server/routesStore.mjs');
    const shared: Store = createMemoryStore();
    await shared.reserve('2026-12-04', 'today', 40, { spent: 50, attempts: 55 });
    const cold = await coldInstance({ ROUTES_DAILY_BUDGET: '60', ROUTES_PLAN_BUDGET: '10' });
    cold.configureRoutesForTest({ store: shared });
    const google = stubGoogle();
    const { json } = await call(cold, 'POST', '/api/travel-curves', ranking(1));
    expect(json.upstream.kind).toBe('daily_budget_reached');
    expect(google.calls).toBe(0);
  });
});

describe('GPS starts and what calls may be for', () => {
  it('routes a GPS start from the rider\'s own location, rounded to about a kilometre', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const golden = { lat: 39.75553, lon: -105.22111 };
    const { status } = await call(server, 'POST', '/api/travel-curves', ranking(2, TODAY, golden));
    expect(status).toBe(200);
    expect(google.bodies.every((body) => body.origin.location.latLng.latitude === 39.76 && body.origin.location.latLng.longitude === -105.22)).toBe(true);
  });

  it('refuses, before the budget or Google, anything the app would never ask', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const one = ranking(1);
    const bad = [
      { ...one, routes: [{ ...one.routes[0], destination: { lat: 40.1234, lon: -105.5678 } }] },
      { ...one, routes: [{ ...one.routes[0], direction: 'sideways' }] },
      { ...one, routes: Array.from({ length: server.MAX_BATCH_ROUTES + 1 }, () => one.routes[0]) },
      { ...one, routes: [] },
      ranking(1, '2026-12-03'),
      ranking(1, TODAY, { lat: 51.5, lon: -0.12 }),
    ];
    for (const body of bad) expect((await call(server, 'POST', '/api/travel-curves', body)).status).toBe(400);
    expect(google.calls).toBe(0);
  });

  it('has no unbudgeted or map routes: the old endpoints are gone and the test drive is off in Production', async () => {
    at(AT_0530);
    const google = stubGoogle();
    const production = await coldInstance({ VERCEL: '1', VERCEL_ENV: 'production' });
    const old = { origin: DENVER, destination: DESTINATIONS[0], direction: 'outbound', date: TODAY };
    expect((await call(production, 'POST', '/api/travel-curve', old)).status).toBe(404);
    expect((await call(production, 'POST', '/api/route-preview', old)).status).toBe(404);
    expect((await call(production, 'POST', '/api/contender-curves', old)).status).toBe(404);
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
    const first = await call(server, 'POST', '/api/travel-curves', ranking(3));
    expect(first.status).toBe(502);
    expect(first.json.upstream.kind).toBe('quota_exceeded');
    // The first wave came back refused; the rest of the 51 were never sent.
    expect(google.calls).toBeLessThanOrEqual(16);
    const sent = google.calls;
    const blocked = await call(server, 'POST', '/api/travel-curves', ranking(3));
    expect(blocked.json.upstream).toMatchObject({ kind: 'quota_exceeded', circuitOpen: true });
    expect(google.calls).toBe(sent);

    // 00:04 Pacific: still closed (quota resets at midnight, the breaker waits five minutes past it).
    refusing = false;
    vi.setSystemTime(Date.parse('2026-12-05T08:04:00Z'));
    expect((await call(server, 'POST', '/api/travel-curves', ranking(1, TOMORROW))).status).toBe(502);
    expect(google.calls).toBe(sent);
    // 00:06 Pacific (1:06 AM in Denver, now 5 December): open again, on a fresh day's budget.
    vi.setSystemTime(Date.parse('2026-12-05T08:06:00Z'));
    const resumed = await call(server, 'POST', '/api/travel-curves', ranking(1, TOMORROW));
    expect(resumed.status).toBe(200);
  });

  it('a standing refusal is probed with one call a day, and each refusal logs everything Google said', async () => {
    at(AT_0530);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const server = await coldInstance();
    // What a valid key whose caller lacks permission gets: no reason Google enumerates, but details that say whose.
    const denied = {
      status: 403,
      payload: {
        error: {
          code: 403,
          status: 'PERMISSION_DENIED',
          message: 'The caller does not have permission',
          details: [
            { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', domain: 'googleapis.com', metadata: { service: 'routes.googleapis.com', consumer: 'projects/123' } },
            { '@type': 'type.googleapis.com/google.rpc.Help', links: [{ url: 'https://console.cloud.google.com/apis/credentials' }] },
          ],
        },
      },
    };
    let refusing = true;
    const google = stubGoogle((_, n) => (refusing ? denied : route(5400 + n)));
    const check = { routes: DESTINATIONS.slice(0, 3).map((destination) => ({ origin: DENVER, destination, timeZone: 'America/Denver' })) };

    const first = await call(server, 'POST', '/api/live-check', check, { 'x-forwarded-for': '203.0.113.1' });
    expect(first.status).toBe(502);
    expect(first.json.upstream).toMatchObject({ kind: 'permission_denied', status: 403, googleStatus: 'PERMISSION_DENIED', reason: null });
    // Google's details stay in the server log: never in what a rider receives.
    expect(JSON.stringify(first.json)).not.toContain('projects/123');
    const logged = () => warn.mock.calls.map((args) => String(args[0]));
    expect(logged().some((line) => line.includes('live-check failed') && line.includes('routes.googleapis.com') && line.includes('projects/123'))).toBe(true);
    // Google gave no reason, so the key was asked about once more, two other ways, and never written down.
    expect(google.secondOpinions).toBe(1);
    const opinion = logged().find((line) => line.includes('second opinion'));
    expect(opinion).toContain('403 PERMISSION_DENIED: The caller does not have permission');
    expect(opinion).toContain('REQUEST_DENIED: This API project is not authorized. [redacted]');
    // And nobody is offered a check that can only fail, until the day it might not.
    const offered = async () => (await call(server, 'GET', '/api/live-check')).json.available;
    expect(await offered()).toBe(false);

    // The next Pacific day: the breaker is over, and one call, not three, asks whether it is fixed.
    vi.setSystemTime(Date.parse('2026-12-05T15:00:00Z'));
    expect(await offered()).toBe(true);
    const sent = google.calls;
    const probe = await call(server, 'POST', '/api/live-check', check, { 'x-forwarded-for': '203.0.113.2' });
    expect(probe.status).toBe(502);
    expect(google.calls).toBe(sent + 1);
    // A failed probe used to be silent; it now logs what Google said.
    expect(logged().some((line) => line.includes('recovery probe failed') && line.includes('consumer'))).toBe(true);

    // Fixed in Google Cloud: the next day's probe gets a route, and the same check is answered in full.
    refusing = false;
    vi.setSystemTime(Date.parse('2026-12-06T15:00:00Z'));
    const fixed = await call(server, 'POST', '/api/live-check', check, { 'x-forwarded-for': '203.0.113.3' });
    expect(fixed.status).toBe(200);
    expect(fixed.json.drives.every(Boolean)).toBe(true);
  });

  it("a new key is not held to the old key's refusal: one call tests it at once, and a used-up quota still waits", async () => {
    at(AT_0530);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const denied = { status: 403, payload: { error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } } };
    const check = { routes: DESTINATIONS.slice(0, 1).map((destination) => ({ origin: DENVER, destination, timeZone: 'America/Denver' })) };
    const { createMemoryStore } = await import('../../server/routesStore.mjs');
    let refusal: GoogleAnswer = denied;
    let refusing = true;
    const google = stubGoogle((_, n) => (refusing ? refusal : route(5400 + n)));
    const deployed = async (store: Store, key: string) => {
      const server = await coldInstance({ GOOGLE_ROUTES_API_KEY: key });
      server.configureRoutesForTest({ store });
      return { offered: async () => (await call(server, 'GET', '/api/live-check')).json.available, tap: (ip: string) => call(server, 'POST', '/api/live-check', check, { 'x-forwarded-for': ip }) };
    };

    const store: Store = createMemoryStore();
    expect((await (await deployed(store, 'old-key')).tap('203.0.113.1')).status).toBe(502);
    expect(JSON.stringify(await store.getBreaker())).not.toContain('old-key');
    // The same key, on another instance: still closed.
    expect(await (await deployed(store, 'old-key')).offered()).toBe(false);
    // Replaced, but no better: one call finds out, and closes it again for the new key too.
    const sent = google.calls;
    const second = await deployed(store, 'new-key');
    expect(await second.offered()).toBe(true);
    expect((await second.tap('203.0.113.2')).status).toBe(502);
    expect(google.calls).toBe(sent + 1);
    expect(await (await deployed(store, 'new-key')).offered()).toBe(false);

    // Quota belongs to the project, which a new key may share.
    refusal = quota;
    const spent: Store = createMemoryStore();
    expect((await (await deployed(spent, 'old-key')).tap('203.0.113.3')).status).toBe(502);
    expect(await (await deployed(spent, 'new-key')).offered()).toBe(false);

    // Replaced with one that works: answered on the first tap.
    refusal = denied;
    const mended: Store = createMemoryStore();
    await (await deployed(mended, 'old-key')).tap('203.0.113.4');
    refusing = false;
    expect((await (await deployed(mended, 'good-key')).tap('203.0.113.5')).status).toBe(200);
  });

  it('starts a fresh budget at midnight Pacific, not at midnight in Denver', async () => {
    const server = await coldInstance({ ROUTES_DAILY_BUDGET: '40', ROUTES_PLAN_BUDGET: '0' });
    const google = stubGoogle();
    // 11:40 PM Pacific on the 4th is 12:40 AM on the 5th in Denver: Denver's "today" has turned, Google's day has not.
    at(Date.parse('2026-12-05T07:40:00Z'));
    expect(server.quotaDay()).toBe('2026-12-04');
    expect((await call(server, 'POST', '/api/travel-curves', ranking(2, TOMORROW))).status).toBe(200);
    expect((await call(server, 'POST', '/api/travel-curves', ranking(2, TOMORROW))).status).toBe(503);
    vi.setSystemTime(Date.parse('2026-12-05T08:10:00Z'));
    expect(server.quotaDay()).toBe('2026-12-05');
    expect((await call(server, 'POST', '/api/travel-curves', ranking(2, TOMORROW))).status).toBe(200);
    expect(google.calls).toBe(80);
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
    const answer = await call(server, 'POST', '/api/travel-curves', ranking(3));
    expect(answer.status).toBe(503);
    expect(answer.json.upstream.kind).toBe('budget_unverifiable');
    expect(google.calls).toBe(0);
  });

  it('spends nothing on Vercel without a database: a per-instance budget would be no ceiling', async () => {
    at(AT_0530);
    const server = await coldInstance({ VERCEL: '1', VERCEL_ENV: 'production', POWNOW_DATABASE_URL: '', DATABASE_URL: '' });
    const google = stubGoogle();
    const { json } = await call(server, 'POST', '/api/travel-curves', ranking(1));
    expect(json.upstream.kind).toBe('budget_unverifiable');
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
    const { json } = await call(preview, 'POST', '/api/travel-curves', ranking(1));
    expect(json.upstream.kind).toBe('daily_budget_reached');
    expect(google.calls).toBe(0);
  });

  it('defaults to 190 a day, 150 for Today and 40 for Plan, and takes a configured ceiling', async () => {
    const server = await coldInstance();
    const config = server.routesConfigFromEnv({ VERCEL: '1', VERCEL_ENV: 'production' });
    expect(config.budget).toEqual({ today: 150, plan: 40 });
    expect(config.attempts.today).toBeGreaterThanOrEqual(150);
    expect(server.routesConfigFromEnv({ VERCEL: '1', VERCEL_ENV: 'production', ROUTES_DAILY_BUDGET: '400', ROUTES_PLAN_BUDGET: '100' }).budget).toEqual({ today: 300, plan: 100 });
  });
});

describe('Check live traffic: only when a rider asks, from the same budget, never cached', () => {
  const check = (count: number, minute?: number) => ({
    routes: DESTINATIONS.slice(0, count).map((destination) => ({ origin: DENVER, destination, minute, timeZone: 'America/Denver' })),
  });
  const rider = { 'x-forwarded-for': '203.0.113.7' };

  it('times the way home from a mountain: three departures, three calls, now and two predictions, nothing kept', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const home = (minute?: number) => ({ origin: DESTINATIONS[0], destination: { lat: 39.739236, lon: -104.990251 }, minute, timeZone: 'America/Denver' });
    const { status, json } = await call(server, 'POST', '/api/live-check', { routes: [home(), home(13 * 60 + 45), home(18 * 60 + 15)] }, rider);
    expect(status).toBe(200);
    expect(google.calls).toBe(3);
    expect(google.bodies.map((body) => typeof body.departureTime)).toEqual(['undefined', 'string', 'string']);
    // The tier is set by the preference, and it is the one every other call here uses.
    expect(new Set(google.bodies.map((body) => body.routingPreference))).toEqual(new Set(['TRAFFIC_AWARE']));
    expect(json.drives.map((drive: { departure: string | null }) => drive.departure === null)).toEqual([true, false, false]);
    // The mountain is exact; the rider's home is only ever sent to about a kilometre.
    const sent = JSON.stringify(google.bodies);
    expect(sent).toContain(String(DESTINATIONS[0]!.lat));
    expect(sent).not.toContain('39.739236');
    // One end has to be a mountain, whichever way it runs.
    expect((await call(server, 'POST', '/api/live-check', { routes: [{ origin: DENVER, destination: DENVER }] }, { 'x-forwarded-for': '203.0.113.99' })).status).toBe(400);
  });

  it('makes one leave-now call per contender, from the Today pool, and keeps nothing', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    const { status, json } = await call(server, 'POST', '/api/live-check', check(3), rider);
    expect(status).toBe(200);
    expect(google.calls).toBe(3);
    expect(json.drives).toHaveLength(3);
    expect(json.drives[0]).toMatchObject({ departure: null, durationMinutes: 91 });
    expect(json.checkedAt).toBeTruthy();
    // No departureTime: Google reads that as now.
    expect(google.bodies.every((body) => body.departureTime === undefined)).toBe(true);
  });

  it("asks about the rider's planned departure when it is still ahead, so live compares with the estimate", async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    // 6:15 AM Denver is ahead of 5:30.
    const { json } = await call(server, 'POST', '/api/live-check', check(1, 375), rider);
    expect(google.bodies[0]!.departureTime).toBe('2026-12-04T13:15:00.000Z');
    expect(json.drives[0].departure).toBe('2026-12-04T13:15:00.000Z');
    // A departure already past is asked as "now".
    expect(server.liveCheckDeparture({ origin: DENVER, destination: DESTINATIONS[0]!, minute: 300, timeZone: 'America/Denver' }, AT_0530)).toBeNull();
  });

  it('allows one check per rider every few minutes, and the second costs nothing', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    expect((await call(server, 'POST', '/api/live-check', check(2), rider)).status).toBe(200);
    const again = await call(server, 'POST', '/api/live-check', check(2), rider);
    expect(again.status).toBe(429);
    expect(again.json.upstream.kind).toBe('rider_cooldown');
    expect(google.calls).toBe(2);
    // Another rider is not held up.
    expect((await call(server, 'POST', '/api/live-check', check(1), { 'x-forwarded-for': '198.51.100.4' })).status).toBe(200);
    // And the first rider can check again once the cooldown is over.
    at(AT_0530 + server.LIVE_CHECK_COOLDOWN_MS + 1000);
    expect((await call(server, 'POST', '/api/live-check', check(1), rider)).status).toBe(200);
  });

  it('keeps no IP address: the cooldown is a daily one-way hash', async () => {
    const server = await coldInstance();
    const name = server.riderLeaseName('203.0.113.7', TODAY);
    expect(name).toMatch(/^rider:[0-9a-f]{24}$/);
    expect(name).not.toContain('203');
    expect(server.riderLeaseName('203.0.113.7', TOMORROW)).not.toBe(name);
  });

  it('spends from the same daily ceiling: a spent Today pool answers "paused" and calls nobody', async () => {
    at(AT_0530);
    const server = await coldInstance({ ROUTES_DAILY_BUDGET: '42', ROUTES_PLAN_BUDGET: '40' });
    const google = stubGoogle();
    const first = await call(server, 'POST', '/api/live-check', check(2), rider);
    expect(first.status).toBe(200);
    const second = await call(server, 'POST', '/api/live-check', check(1), { 'x-forwarded-for': '198.51.100.9' });
    expect(second.status).toBe(503);
    expect(second.json.upstream.kind).toBe('daily_budget_reached');
    expect(google.calls).toBe(2);
  });

  it('fails closed: no shared store on Vercel, Preview, or a broken store each make no call', async () => {
    at(AT_0530);
    const noStore = await coldInstance({ VERCEL: '1', VERCEL_ENV: 'production', POWNOW_DATABASE_URL: '', DATABASE_URL: '' });
    let google = stubGoogle();
    expect((await call(noStore, 'POST', '/api/live-check', check(1), rider)).json.upstream.kind).toBe('budget_unverifiable');
    expect(google.calls).toBe(0);

    const preview = await coldInstance({ VERCEL: '1', VERCEL_ENV: 'preview', ROUTES_DAILY_BUDGET: '999' });
    const { createMemoryStore } = await import('../../server/routesStore.mjs');
    preview.configureRoutesForTest({ store: { ...createMemoryStore(), shared: true } as never });
    google = stubGoogle();
    expect((await call(preview, 'POST', '/api/live-check', check(1), rider)).json.upstream.kind).toBe('daily_budget_reached');
    expect((await call(preview, 'GET', '/api/live-check')).json).toEqual({ available: false });
    expect(google.calls).toBe(0);

    const broken = await coldInstance();
    const down = new Error('store down');
    broken.configureRoutesForTest({ store: { ...createMemoryStore(), acquireLease: async () => { throw down; } } as never });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    google = stubGoogle();
    const answer = await call(broken, 'POST', '/api/live-check', check(1), rider);
    expect(answer.status).toBe(503);
    expect(answer.json.upstream.kind).toBe('budget_unverifiable');
    expect(google.calls).toBe(0);
  });

  it('refuses more than three contenders, an unknown destination or an implausible origin, before any cost', async () => {
    at(AT_0530);
    const server = await coldInstance();
    const google = stubGoogle();
    expect((await call(server, 'POST', '/api/live-check', check(4), rider)).status).toBe(400);
    expect((await call(server, 'POST', '/api/live-check', { routes: [{ origin: DENVER, destination: { lat: 1, lon: 2 } }] }, rider)).status).toBe(400);
    expect((await call(server, 'POST', '/api/live-check', { routes: [{ origin: { lat: 51.5, lon: -0.1 }, destination: DESTINATIONS[0] }] }, rider)).status).toBe(400);
    expect((await call(server, 'POST', '/api/live-check', { routes: [] }, rider)).status).toBe(400);
    expect(google.calls).toBe(0);
  });

  it("answers Google's refusal with codes only, and opens the breaker", async () => {
    at(AT_0530);
    const server = await coldInstance();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const google = stubGoogle(() => ({ status: 429, payload: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for key test-key-not-a-real-one' } } }));
    const answer = await call(server, 'POST', '/api/live-check', check(2), rider);
    expect(answer.status).toBe(502);
    expect(answer.json.upstream.kind).toBe('quota_exceeded');
    expect(JSON.stringify(answer.json)).not.toContain('test-key');
    const next = await call(server, 'POST', '/api/live-check', check(1), { 'x-forwarded-for': '198.51.100.20' });
    expect(next.json.upstream.circuitOpen).toBe(true);
    expect(google.calls).toBe(2);
    // A quota refusal already says why: no second opinion.
    expect(google.secondOpinions).toBe(0);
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
    expect(ops.json.googleRoutes).toMatchObject({ dailyBudget: 190, pools: { today: { limit: 150 }, plan: { limit: 40 } } });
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
