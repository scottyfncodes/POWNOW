import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyRoutesFailure,
  dominantFailure,
  localToUtcIso,
  planDepartureMinutes,
  publicRoutesFailure,
  readBody,
  redactForLog,
  resolveTimeZone,
} from '../../server/index.mjs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

/**
 * The proxy's pure helpers, tested from the same suite as everything else.
 * The server's network paths (Google, CDOT, SNOTEL) are not exercised here —
 * they are thin fetch-and-normalize wrappers whose shapes the client-side
 * provider tests cover — but the time arithmetic is exactly the kind of
 * thing that fails silently in production and never in a demo.
 */
const TZ = 'America/Denver';
const OUTBOUND = [240, 270, 300, 330, 360, 390, 420, 450, 480];

/** A UTC instant for a Denver wall-clock time on a given date. */
const denver = (date: string, hour: number, minute = 0) => new Date(localToUtcIso(date, hour * 60 + minute, TZ)).getTime();

describe('localToUtcIso', () => {
  it('converts Mountain Standard Time (UTC−7) in January', () => {
    expect(localToUtcIso('2026-01-17', 5 * 60 + 18, TZ)).toBe('2026-01-17T12:18:00.000Z');
  });

  it('converts Mountain Daylight Time (UTC−6) in April', () => {
    expect(localToUtcIso('2026-04-11', 5 * 60, TZ)).toBe('2026-04-11T11:00:00.000Z');
  });

  it('converts Pacific Standard Time (UTC−8) for a California mountain', () => {
    expect(localToUtcIso('2026-01-17', 5 * 60, 'America/Los_Angeles')).toBe('2026-01-17T13:00:00.000Z');
  });
});

describe('resolveTimeZone', () => {
  it('honors the two zones the dataset uses', () => {
    expect(resolveTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(resolveTimeZone('America/Denver')).toBe('America/Denver');
  });

  it('falls back to the server default for anything else', () => {
    expect(resolveTimeZone('Europe/Paris')).toBe('America/Denver');
    expect(resolveTimeZone(undefined)).toBe('America/Denver');
    expect(resolveTimeZone(42)).toBe('America/Denver');
  });
});

describe('planDepartureMinutes — never asks Google about a departure already behind us', () => {
  it('leaves a future date untouched', () => {
    const plan = planDepartureMinutes(OUTBOUND, '2026-01-18', denver('2026-01-17', 20), TZ);
    expect(plan.map((p) => p.minute)).toEqual(OUTBOUND);
    expect(plan.every((p) => p.departureIso !== null)).toBe(true);
  });

  it('leaves today untouched when the whole grid is still ahead', () => {
    const plan = planDepartureMinutes(OUTBOUND, '2026-01-17', denver('2026-01-17', 3, 30), TZ);
    expect(plan.map((p) => p.minute)).toEqual(OUTBOUND);
  });

  it('drops past grid points and anchors the curve at "now" (no departureTime) once the day is under way', () => {
    const plan = planDepartureMinutes(OUTBOUND, '2026-01-17', denver('2026-01-17', 6, 12), TZ);
    expect(plan[0]).toEqual({ minute: 372, departureIso: null });
    expect(plan.slice(1).map((p) => p.minute)).toEqual([390, 420, 450, 480]);
    expect(plan.slice(1).every((p) => p.departureIso !== null)).toBe(true);
  });

  it('keeps a single "now" sample when every grid point is already past, rather than returning nothing', () => {
    const plan = planDepartureMinutes(OUTBOUND, '2026-01-17', denver('2026-01-17', 9, 5), TZ);
    expect(plan).toEqual([{ minute: 545, departureIso: null }]);
  });

  it('treats a grid point within two minutes of now as past — Google would reject it by the time it arrives', () => {
    const plan = planDepartureMinutes(OUTBOUND, '2026-01-17', denver('2026-01-17', 4, 59), TZ);
    expect(plan[0]?.departureIso).toBeNull();
    expect(plan[1]?.minute).toBe(330);
  });
});

describe('readBody — the same router serves a stream (node:http) and a pre-parsed body (Vercel)', () => {
  it('reads a raw stream', async () => {
    const req = Readable.from([Buffer.from('{"a":1}')]) as unknown as IncomingMessage;
    expect(await readBody(req)).toBe('{"a":1}');
  });

  it('accepts a body a serverless runtime already parsed, as an object or a string', async () => {
    const parsed = { body: { a: 1 } } as unknown as IncomingMessage & { body?: unknown };
    expect(await readBody(parsed)).toBe('{"a":1}');
    const raw = { body: '{"b":2}' } as unknown as IncomingMessage & { body?: unknown };
    expect(await readBody(raw)).toBe('{"b":2}');
  });
});

/** Google's error envelope, as the Routes API sends it. */
const googleError = (code: number, status: string, reason: string | null, message: string) => ({
  error: {
    code,
    message,
    status,
    details: reason ? [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com' }] : [],
  },
});

describe('classifyRoutesFailure: says which thing is wrong with Google Routes', () => {
  it.each([
    [403, 'PERMISSION_DENIED', 'API_KEY_SERVICE_BLOCKED', 'key_restricted'],
    [403, 'PERMISSION_DENIED', 'API_KEY_HTTP_REFERRER_BLOCKED', 'key_restricted'],
    [403, 'PERMISSION_DENIED', 'API_KEY_IP_ADDRESS_BLOCKED', 'key_restricted'],
    [403, 'PERMISSION_DENIED', 'SERVICE_DISABLED', 'api_not_enabled'],
    [403, 'PERMISSION_DENIED', 'BILLING_DISABLED', 'billing_disabled'],
    [400, 'INVALID_ARGUMENT', 'API_KEY_INVALID', 'key_invalid'],
    [429, 'RESOURCE_EXHAUSTED', 'RATE_LIMIT_EXCEEDED', 'quota_exceeded'],
    [403, 'PERMISSION_DENIED', 'CONSUMER_SUSPENDED', 'project_suspended'],
  ])('%i %s %s is %s', (code, status, reason, kind) => {
    const failure = classifyRoutesFailure(code, googleError(code, status, reason, 'text'));
    expect(failure).toMatchObject({ kind, upstreamStatus: code, googleStatus: status, reason });
  });

  it('falls back to the HTTP status when Google names no reason', () => {
    expect(classifyRoutesFailure(429, googleError(429, 'RESOURCE_EXHAUSTED', null, 'Quota exceeded')).kind).toBe('quota_exceeded');
    expect(classifyRoutesFailure(403, googleError(403, 'PERMISSION_DENIED', null, 'Denied')).kind).toBe('permission_denied');
    expect(classifyRoutesFailure(400, googleError(400, 'INVALID_ARGUMENT', null, 'Timestamp must be set to a future time.')).kind).toBe('bad_request');
    expect(classifyRoutesFailure(400, googleError(400, 'INVALID_ARGUMENT', null, 'API key not valid. Please pass a valid API key.')).kind).toBe('key_invalid');
    expect(classifyRoutesFailure(503, null).kind).toBe('upstream_error');
  });

  it('keeps every detail Google sent, for the server log: type, ErrorInfo metadata, Help links', () => {
    const failure = classifyRoutesFailure(403, {
      error: {
        code: 403,
        status: 'PERMISSION_DENIED',
        message: 'The caller does not have permission',
        details: [
          { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', domain: 'googleapis.com', metadata: { service: 'routes.googleapis.com' } },
          { '@type': 'type.googleapis.com/google.rpc.Help', links: [{ description: 'x', url: 'https://console.cloud.google.com/' }] },
        ],
      },
    });
    expect(failure.kind).toBe('permission_denied');
    expect(failure.details).toEqual([
      { type: 'google.rpc.ErrorInfo', domain: 'googleapis.com', metadata: { service: 'routes.googleapis.com' } },
      { type: 'google.rpc.Help', links: ['https://console.cloud.google.com/'] },
    ]);
    expect(publicRoutesFailure(failure).upstream).not.toHaveProperty('details');
    expect(classifyRoutesFailure(403, googleError(403, 'PERMISSION_DENIED', null, 'Denied')).details).toBeUndefined();
  });

  it('calls a 200 with no route what it is, rather than an error of ours', () => {
    expect(classifyRoutesFailure(200, {}).kind).toBe('no_route');
    expect(classifyRoutesFailure(200, { routes: [] }).kind).toBe('no_route');
  });

  it('passes through only values shaped like Google enums', () => {
    const failure = classifyRoutesFailure(403, {
      error: { status: 'see https://evil.example', details: [{ reason: '<script>' }] },
    });
    expect(failure.googleStatus).toBeNull();
    expect(failure.reason).toBeNull();
    expect(failure.kind).toBe('permission_denied');
  });
});

describe('publicRoutesFailure: what a browser is told', () => {
  it('carries the codes and a fixed sentence, never Google\'s own text', () => {
    const failure = classifyRoutesFailure(
      403,
      googleError(403, 'PERMISSION_DENIED', 'BILLING_DISABLED', 'Billing is disabled for project #123456789012.'),
    );
    const body = publicRoutesFailure(failure);
    expect(body.upstream).toEqual({
      service: 'google-routes',
      kind: 'billing_disabled',
      status: 403,
      googleStatus: 'PERMISSION_DENIED',
      reason: 'BILLING_DISABLED',
      circuitOpen: false,
    });
    expect(body.error).toMatch(/billing/i);
    expect(JSON.stringify(body)).not.toContain('123456789012');
  });
});

describe('redactForLog: Google\'s message is logged, a credential never is', () => {
  it('removes the configured key and anything shaped like one', () => {
    const text = 'Bad key secret-key-value and AIzaSyA1234567890abcdefghij, see ?key=abc123&x=1';
    const out = redactForLog(text, ['secret-key-value']);
    expect(out).not.toContain('secret-key-value');
    expect(out).not.toContain('AIzaSyA1234567890abcdefghij');
    expect(out).not.toContain('abc123');
    expect(out).toContain('[redacted]');
  });

  it('is null when Google sent no message', () => {
    expect(redactForLog(null)).toBeNull();
  });
});

describe('dominantFailure: one stray timeout does not hide the real reason', () => {
  it('reports the reason most samples hit', () => {
    const blocked = classifyRoutesFailure(403, googleError(403, 'PERMISSION_DENIED', 'API_KEY_SERVICE_BLOCKED', 'x'));
    const timeout = { kind: 'timeout', upstreamStatus: null, googleStatus: null, reason: null, message: null };
    expect(dominantFailure([timeout, blocked, blocked]).kind).toBe('key_restricted');
  });
});

describe('the traffic routes, end to end with Google stubbed', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  /** The router with a key configured, and a Google that answers every call the same way. */
  async function routerWithGoogle(status: number, payload: unknown) {
    vi.resetModules();
    vi.stubEnv('GOOGLE_ROUTES_API_KEY', 'test-key-not-a-real-one');
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchSpy);
    const { handleRequest } = await import('../../server/index.mjs');
    return { handleRequest, fetchSpy };
  }

  async function call(handleRequest: (req: never, res: never) => Promise<void>, path: string, body: unknown) {
    const req = Object.assign(Readable.from([]), {
      method: 'POST',
      url: path,
      headers: { host: 'localhost', 'content-type': 'application/json' },
      body,
      socket: { remoteAddress: '127.0.0.1' },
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
    await handleRequest(req as never, res as never);
    return { status, json: JSON.parse(text) };
  }

  /** One route-direction, for a day far enough ahead that every departure is sampled. */
  const curveBody = {
    date: '2099-01-17',
    routes: [{ origin: { lat: 39.7392, lon: -104.9903 }, destination: { lat: 39.5022, lon: -106.1497 }, direction: 'outbound' }],
  };

  it('answers a blocked key with a 502 that names the reason, logs it, and leaks nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { handleRequest } = await routerWithGoogle(
      403,
      googleError(403, 'PERMISSION_DENIED', 'API_KEY_SERVICE_BLOCKED', 'Requests to this API routes.googleapis.com are blocked. key test-key-not-a-real-one'),
    );
    const { status, json } = await call(handleRequest, '/api/travel-curves', curveBody);
    expect(status).toBe(502);
    expect(json.upstream).toMatchObject({ kind: 'key_restricted', status: 403, reason: 'API_KEY_SERVICE_BLOCKED' });
    expect(json.curves).toBeUndefined();
    expect(JSON.stringify(json)).not.toContain('test-key-not-a-real-one');
    const logged = warn.mock.calls.map((args) => String(args[0]));
    expect(logged.some((line) => line.includes('API_KEY_SERVICE_BLOCKED'))).toBe(true);
    expect(logged.some((line) => line.includes('test-key-not-a-real-one'))).toBe(false);
  });

  it('still returns a real curve, built only from what Google reported', async () => {
    const { handleRequest, fetchSpy } = await routerWithGoogle(200, { routes: [{ duration: '5400s', distanceMeters: 120_000 }] });
    const { status, json } = await call(handleRequest, '/api/travel-curves', curveBody);
    expect(status).toBe(200);
    expect(json.curves).toHaveLength(1);
    expect(json.curves[0].samples).toHaveLength(9);
    expect(json.curves[0].samples[0]).toEqual({ departure: 240, durationMinutes: 90, congestion: 0 });
    expect(json.curves[0].distanceMiles).toBeCloseTo(74.6, 1);
    expect(fetchSpy).toHaveBeenCalledTimes(9);
  });

  it('reports a 200 with no route as no_route, not as a fabricated time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { handleRequest } = await routerWithGoogle(200, {});
    const { status, json } = await call(handleRequest, '/api/travel-curves', curveBody);
    expect(status).toBe(502);
    expect(json.upstream.kind).toBe('no_route');
    expect(json.curves).toBeUndefined();
  });
});

describe('the CDOT feeds', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** CDOT as it behaves live: 100 records a page, the next page's offset in a header as a Python bytes literal. */
  async function get(path: string, pages: Record<string, { features: unknown[]; next?: string; status?: number }>) {
    vi.resetModules();
    vi.stubEnv('COTRIP_API_KEY', 'cdot-test-key');
    const fetchSpy = vi.fn(async (href: string) => {
      const url = new URL(href);
      const page = pages[`${url.pathname.split('/').pop()}${url.searchParams.get('offset') ? `@${url.searchParams.get('offset')}` : ''}`];
      if (!page) return new Response('{}', { status: 500 });
      return new Response(JSON.stringify({ type: 'FeatureCollection', features: page.features }), {
        status: page.status ?? 200,
        headers: { 'next-offset': page.next ? `b'${page.next}'` : 'None' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const { handleRequest } = await import('../../server/index.mjs');
    const req = Object.assign(Readable.from([]), { method: 'GET', url: path, headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } });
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
    };
    await handleRequest(req as never, res as never);
    return { status, text, json: JSON.parse(text) };
  }

  const section = (name: string, primaryMP: number, secondaryMP: number, conditionDescription: string, sourceType = 'OPERATOR') => ({
    type: 'Feature',
    geometry: null,
    properties: { routeName: 'I-70', name, primaryMP, secondaryMP, currentConditions: [{ conditionDescription, sourceType, updateTime: 1798600000000 }] },
  });

  it('reads every page of road conditions, with each section\'s own markers and update time', async () => {
    const { status, json } = await get('/api/road-conditions', {
      roadConditions: { features: [section('Vail', 176, 190, '3 - dry')], next: 'abc=' },
      'roadConditions@abc=': { features: [section('Idaho Springs', 238.7, 252.4, '9 - icy spots'), section('Forecast', 238.7, 252.4, 'forecast text included', 'NDFD')] },
      incidents: { features: [] },
    });
    expect(status).toBe(200);
    expect(json.events).toHaveLength(2);
    expect(json.events[1]).toMatchObject({ description: '9 - icy spots', startMarker: 238.7, endMarker: 252.4, lastUpdated: new Date(1798600000000).toISOString() });
  });

  it('fails the whole read when a page is missing: half the state\'s roads never pass for all of them', async () => {
    const { status, text } = await get('/api/road-conditions', {
      roadConditions: { features: [section('Vail', 176, 190, '3 - dry')], next: 'abc=' },
      incidents: { features: [] },
    });
    expect(status).toBe(502);
    expect(text).not.toContain('cdot-test-key');
  });

  const time = (name: string, route: string, startMarker: number, endMarker: number, travelTime = 4920) => ({
    type: 'Feature',
    properties: { id: `OpenTMS-${name}`, name, travelTime, lastUpdated: '2026-12-30T02:20:42.767Z', segmentParts: [{ route, startMarker, endMarker }] },
  });

  it('serves travel times as minutes for a named stretch, and drops records whose markers are on another road', async () => {
    const { status, json } = await get('/api/travel-times', {
      destinations: {
        features: [
          time('070E177 Vail (VMS) to DEN/C-470', 'I-70E', 177, 259.8),
          time('070W232 US 40/Empire to Tunnel (east entrance)', 'I-70W', 232, 215.39, 960),
          time('070E204 Silverthorne to DIA', 'I-70E', 204.6, 10),
          time('470W006 Quincy to I-70', 'CO-470W', 6.9, 0),
          time('070E177 Vail (VMS) to Frisco', 'I-70E', 177, 200.8, 0),
        ],
      },
    });
    expect(status).toBe(200);
    expect(json.segments.map((s: { name: string; minutes: number }) => [s.name, s.minutes])).toEqual([['Vail to C-470', 82], ['US 40/Empire to Tunnel', 16]]);
    expect(Date.parse(json.checkedAt)).not.toBeNaN();
  });

  it('answers 502, never an empty list, when CDOT refuses', async () => {
    expect((await get('/api/travel-times', { destinations: { features: [], status: 403 } })).status).toBe(502);
  });
});

describe('the UDOT road-conditions route', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function get(env: Record<string, string>, upstream: { status: number; body: unknown }) {
    vi.resetModules();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const fetchSpy = vi.fn(async (_url: string) => new Response(JSON.stringify(upstream.body), { status: upstream.status }));
    vi.stubGlobal('fetch', fetchSpy);
    const { handleRequest } = await import('../../server/index.mjs');
    const req = Object.assign(Readable.from([]), {
      method: 'GET',
      url: '/api/udot-road-conditions',
      headers: { host: 'localhost' },
      socket: { remoteAddress: '127.0.0.1' },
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
    await handleRequest(req as never, res as never);
    return { status, text, json: JSON.parse(text), fetchSpy };
  }

  it('answers 503 and calls nobody until a UDOT key is configured', async () => {
    const { status, json, fetchSpy } = await get({ UDOT_API_KEY: '' }, { status: 200, body: [] });
    expect(status).toBe(503);
    expect(json.notConfigured).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('calls UDOT once with the key, and never repeats the key to the browser on failure', async () => {
    const { status, text, fetchSpy } = await get({ UDOT_API_KEY: 'udot-test-key' }, { status: 500, body: {} });
    expect(status).toBe(502);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]![0])).toContain('key=udot-test-key');
    expect(text).not.toContain('udot-test-key');
  });
});

describe('the /api/snotel route', () => {
  afterEach(() => vi.resetModules());

  async function get(path: string, answer: () => Promise<{ readings: Record<string, unknown>; stale: boolean }>) {
    vi.resetModules();
    const { handleRequest, configureSnotelForTest } = await import('../../server/index.mjs');
    configureSnotelForTest({
      readings: vi.fn(answer),
      daily: vi.fn(),
      stationsFor: vi.fn(),
      stats: { dataRequests: 0, metaRequests: 0, failures: 0, servedStale: 0, lastFailure: null },
    } as never);
    const req = Object.assign(Readable.from([]), {
      method: 'GET',
      url: path,
      headers: { host: 'localhost' },
      socket: { remoteAddress: '127.0.0.1' },
    }) as unknown as IncomingMessage;
    let status = 0;
    let text = '';
    let headers: Record<string, string> = {};
    const res = {
      headersSent: false,
      writeHead(code: number, h?: Record<string, string>) {
        status = code;
        headers = { ...headers, ...(h ?? {}) };
        return res;
      },
      setHeader(name: string, value: string) {
        headers[name] = value;
      },
      end(chunk?: string) {
        text = chunk ?? '';
      },
    } as unknown as ServerResponse;
    await handleRequest(req as never, res as never);
    return { status, json: JSON.parse(text), cacheControl: headers['Cache-Control'] ?? headers['cache-control'] ?? '' };
  }

  const reading = { stationId: '1:CO:SNTL', stationName: 'Alpha', series: [], sourceTimestamp: '2026-12-05T06:00:00.000Z' };

  it('lets the CDN keep a fresh answer', async () => {
    const { status, json, cacheControl } = await get('/api/snotel?stations=1:CO:SNTL', async () => ({ readings: { '1:CO:SNTL': reading }, stale: false }));
    expect(status).toBe(200);
    expect(json).toMatchObject({ stale: false, readings: { '1:CO:SNTL': { stationName: 'Alpha' } } });
    expect(cacheControl).toContain('s-maxage');
  });

  it('serves a last-good copy marked stale, and never lets the CDN extend it', async () => {
    const { status, json, cacheControl } = await get('/api/snotel?station=1:CO:SNTL', async () => ({ readings: { '1:CO:SNTL': { ...reading, stale: true } }, stale: true }));
    expect(status).toBe(200);
    expect(json).toMatchObject({ stationName: 'Alpha', stale: true, sourceTimestamp: reading.sourceTimestamp });
    expect(cacheControl).not.toContain('s-maxage');
  });

  it('marks each stored reading in a batch, so one silent station does not make the rest stale', async () => {
    const { json, cacheControl } = await get('/api/snotel?stations=1:CO:SNTL,2:UT:SNTL', async () => ({
      readings: { '1:CO:SNTL': { ...reading, stale: false }, '2:UT:SNTL': { ...reading, stationId: '2:UT:SNTL', stale: true } },
      stale: true,
    }));
    expect(json.readings['1:CO:SNTL'].stale).toBe(false);
    expect(json.readings['2:UT:SNTL'].stale).toBe(true);
    expect(cacheControl).not.toContain('s-maxage');
  });

  it('says why NRCS failed when there is nothing to fall back on', async () => {
    const { status, json } = await get('/api/snotel?stations=1:CO:SNTL', async () => {
      throw new Error('NRCS SNOTEL (data) did not answer within 10000 ms.');
    });
    expect(status).toBe(502);
    expect(json.error).toContain('did not answer within');
  });
});
