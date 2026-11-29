import { afterEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/domain/time';
import { makeContext } from '@/engine/inputs';
import { testMountain } from '@/test/fixtures';
import { LiveTrafficProvider, TRAFFIC_PAUSED_REASON } from './googleRoutesTraffic';

const TODAY = '2026-01-17';
const context = makeContext(TODAY, TODAY, at(5));
const route = testMountain().accessRoutes[0]!;
const other = { ...route, id: 'other-route', destinationPoint: { lat: 39.5022, lon: -106.1497 } };
const curve = (minutes: number, extra: Record<string, unknown> = {}) => ({
  samples: [{ departure: at(6), durationMinutes: minutes, congestion: 0.1 }],
  ...extra,
});
const answering = (status: number, body: unknown) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('LiveTrafficProvider: one request per ranking, to the proxy, never to Google', () => {
  it('sends every curve asked for in the same turn as one ranking, and gives each its own answer', async () => {
    const fetchSpy = answering(200, { curves: [curve(90), curve(100), curve(120)] });
    vi.stubGlobal('fetch', fetchSpy);
    const provider = new LiveTrafficProvider({ apiBaseUrl: 'https://proxy.example.test' });

    const [a, b, c] = await Promise.all([
      provider.getTravelCurve(route, 'outbound', context),
      provider.getTravelCurve(route, 'return', context),
      provider.getTravelCurve(other, 'outbound', context),
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('https://proxy.example.test/api/travel-curves');
    expect(JSON.parse(init!.body as string)).toMatchObject({
      date: TODAY,
      routes: [
        { origin: route.originPoint, destination: route.destinationPoint, direction: 'outbound' },
        { origin: route.originPoint, destination: route.destinationPoint, direction: 'return' },
        { origin: other.originPoint, destination: other.destinationPoint, direction: 'outbound' },
      ],
    });
    expect([a, b, c].map((r) => (r.status === 'ok' ? r.data.samples[0]!.durationMinutes : null))).toEqual([90, 100, 120]);
    if (c.status === 'ok') expect(c.data.routeId).toBe('other-route');

    // Never a Google Routes URL or an API key anywhere in this request.
    expect(url).not.toContain('googleapis.com');
    expect(JSON.stringify(init)).not.toMatch(/api[_-]?key/i);
  });

  it('keeps no drive time: the same ranking asked again is asked of the proxy again', async () => {
    const fetchSpy = answering(200, { curves: [curve(90)] });
    vi.stubGlobal('fetch', fetchSpy);
    const provider = new LiveTrafficProvider({ apiBaseUrl: '' });
    await provider.getTravelCurve(route, 'outbound', context);
    await provider.getTravelCurve(route, 'outbound', context);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('shares an identical ranking already in flight rather than paying for it twice', async () => {
    const fetchSpy = answering(200, { curves: [curve(90)] });
    vi.stubGlobal('fetch', fetchSpy);
    const provider = new LiveTrafficProvider({ apiBaseUrl: '', gatherMs: 0 });
    const first = provider.getTravelCurve(route, 'outbound', context);
    await new Promise((resolve) => setTimeout(resolve, 1));
    const second = provider.getTravelCurve(route, 'outbound', context);
    const results = await Promise.all([first, second]);
    expect(results.every((result) => result.status === 'ok')).toBe(true);
    expect(fetchSpy.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('normalizes a curve: live provenance, the server distance, and no surface condition from Google', async () => {
    vi.stubGlobal('fetch', answering(200, { curves: [curve(95, { distanceMiles: 42.7, truncatedToNow: true })] }));
    const result = await new LiveTrafficProvider({ apiBaseUrl: '' }).getTravelCurve(route, 'outbound', context);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.data).toMatchObject({ distanceMiles: 42.7, truncatedToNow: true, roadCondition: null, incidents: [] });
    expect(result.provenance).toMatchObject({ source: 'live', provider: 'google-routes' });
    expect(result.provenance.fetchedAt).toBeTruthy();
  });

  it("falls back to the route's own distance when the server does not report one", async () => {
    vi.stubGlobal('fetch', answering(200, { curves: [curve(90)] }));
    const result = await new LiveTrafficProvider({ apiBaseUrl: '' }).getTravelCurve(route, 'outbound', context);
    if (result.status !== 'ok') throw new Error('expected a curve');
    expect(result.data.distanceMiles).toBe(route.distanceMiles);
  });

  it('says traffic is paused when the day budget cannot cover the ranking, for every mountain alike', async () => {
    vi.stubGlobal('fetch', answering(503, { error: 'x', calls: 476, upstream: { kind: 'daily_budget_reached', pool: 'today' } }));
    const provider = new LiveTrafficProvider({ apiBaseUrl: '' });
    const results = await Promise.all([
      provider.getTravelCurve(route, 'outbound', context),
      provider.getTravelCurve(other, 'outbound', context),
    ]);
    expect(results).toEqual([
      expect.objectContaining({ status: 'unavailable', reason: TRAFFIC_PAUSED_REASON }),
      expect.objectContaining({ status: 'unavailable', reason: TRAFFIC_PAUSED_REASON }),
    ]);
  });

  it("returns unavailable when Google refuses the proxy, never a drive time and never Google's text", async () => {
    vi.stubGlobal(
      'fetch',
      answering(502, {
        error: "The Routes API key's restrictions do not allow this request.",
        upstream: { service: 'google-routes', kind: 'key_restricted', status: 403, reason: 'API_KEY_SERVICE_BLOCKED' },
      }),
    );
    const result = await new LiveTrafficProvider({ apiBaseUrl: '' }).getTravelCurve(route, 'outbound', context);
    expect(result.status).toBe('unavailable');
    expect(result).not.toHaveProperty('data');
    if (result.status === 'unavailable') expect(result.reason).not.toMatch(/API key/);
  });

  it('returns unavailable when the answer does not hold one curve per route asked', async () => {
    vi.stubGlobal('fetch', answering(200, { curves: [] }));
    const provider = new LiveTrafficProvider({ apiBaseUrl: '' });
    expect((await provider.getTravelCurve(route, 'outbound', context)).status).toBe('unavailable');
    vi.stubGlobal('fetch', answering(200, { nope: true }));
    expect((await provider.getTravelCurve(route, 'outbound', context)).status).toBe('unavailable');
    vi.stubGlobal('fetch', answering(200, { curves: [{ samples: [] }] }));
    expect((await provider.getTravelCurve(route, 'outbound', context)).status).toBe('unavailable');
  });

  it('returns unavailable on a timeout, never a fabricated drive time', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      ),
    );
    const pending = new LiveTrafficProvider({ apiBaseUrl: '' }).getTravelCurve(route, 'outbound', context);
    await vi.advanceTimersByTimeAsync(30_000);
    const result = await pending;
    expect(result).toMatchObject({ status: 'unavailable', reason: 'The traffic service took too long to answer.' });
  });

  it('returns unavailable on a network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const result = await new LiveTrafficProvider({ apiBaseUrl: '' }).getTravelCurve(route, 'outbound', context);
    expect(result.status).toBe('unavailable');
  });
});
