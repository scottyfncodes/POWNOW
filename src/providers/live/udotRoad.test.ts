import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeRoadReport } from '@/domain/road';
import { at } from '@/domain/time';
import { makeContext } from '@/engine/inputs';
import { decodePolylinePoints, normalizeUdotSegment, udotRouteOf } from '../../../server/index.mjs';
import { clearProviderCaches } from './fetchCache';
import { NOT_CONNECTED, RoadReportsProvider } from './roadReports';
import { UdotRoadProvider, udotSegmentCondition, type UdotSegment } from './udotRoad';

const TODAY = '2026-12-12';
const today = makeContext(TODAY, TODAY, at(6));
const NOW = new Date('2026-12-12T13:00:00Z');

/** Google's polyline encoding, to build records shaped exactly like UDOT's. */
function encode(points: [number, number][]): string {
  let out = '';
  let prevLat = 0;
  let prevLon = 0;
  const put = (value: number) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const [lat, lon] of points) {
    const la = Math.round(lat * 1e5);
    const lo = Math.round(lon * 1e5);
    put(la - prevLat);
    put(lo - prevLon);
    prevLat = la;
    prevLon = lo;
  }
  return out;
}

/** A record in the shape UDOT documents (udottraffic.utah.gov/help/endpoint/roadconditions). */
const record = (overrides: Record<string, unknown> = {}) => ({
  Id: 2101,
  SourceId: '210',
  RoadCondition: 'Dry',
  WeatherCondition: 'Fair',
  Restriction: 'none',
  RoadwayName: 'SR-210 Wasatch Blvd to Alta',
  // The mouth of Little Cottonwood Canyon up to Alta.
  EncodedPolyline: [encode([[40.572, -111.79], [40.58, -111.72], [40.59, -111.64]])],
  LastUpdated: Math.round(NOW.getTime() / 1000) - 600,
  ...overrides,
});
const segment = (overrides: Record<string, unknown> = {}): UdotSegment => normalizeUdotSegment(record(overrides))!;

function proxy(answer: { status: number; body: unknown }) {
  const fetchSpy = vi.fn(async (url: string) =>
    String(url).endsWith('/api/udot-road-conditions')
      ? new Response(JSON.stringify(answer.body), { status: answer.status })
      : new Response('{}', { status: 404 }),
  );
  vi.stubGlobal('fetch', fetchSpy);
  return fetchSpy;
}
const provider = () => new UdotRoadProvider({ apiBaseUrl: '', notConnected: NOT_CONNECTED.utah! });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearProviderCaches();
});

describe('server: UDOT records are cut down to what matching needs', () => {
  it("decodes UDOT's documented sample polyline to points in Utah", () => {
    // The sample from UDOT's own documentation: I-15, Idaho state line to Tremonton.
    const points = decodePolylinePoints('cyjgFngxnTnbAi_EnDavEic@ejDj|BcxCjWouAz`AqaDli@[y@sjClqDsBxzAwaCptBulBus@oiCv^cvD');
    expect(points.length).toBeGreaterThan(5);
    for (const [lat, lon] of points) {
      expect(lat).toBeGreaterThan(36);
      expect(lon).toBeLessThan(-108);
    }
  });

  it('reads the route from the roadway name, including UDOT\'s "U-" form for state routes', () => {
    expect(udotRouteOf('SR-210 Wasatch Blvd to Alta')).toBe('SR-210');
    expect(udotRouteOf('U-190 Big Cottonwood Canyon')).toBe('SR-190');
    expect(udotRouteOf('I-80 Parleys Summit')).toBe('I-80');
    expect(udotRouteOf('US 189 Provo Canyon')).toBe('US-189');
    expect(udotRouteOf('Little Cottonwood Canyon')).toBeNull();
  });

  it('keeps UDOT\'s words, its update time and the segment bounds; "none" is no restriction', () => {
    expect(segment()).toEqual({
      id: 2101,
      roadway: 'SR-210 Wasatch Blvd to Alta',
      route: 'SR-210',
      roadCondition: 'Dry',
      weatherCondition: 'Fair',
      restriction: null,
      updated: new Date(NOW.getTime() - 600_000).toISOString(),
      bounds: [40.572, 40.59, -111.79, -111.64],
    });
  });

  it('accepts the polyline as a string too, and drops records it cannot place', () => {
    expect(normalizeUdotSegment(record({ EncodedPolyline: encode([[40.6, -111.7]]) }))?.bounds).toEqual([40.6, 40.6, -111.7, -111.7]);
    expect(normalizeUdotSegment(record({ EncodedPolyline: [] }))).toBeNull();
    expect(normalizeUdotSegment(record({ RoadwayName: 'Canyon road' }))).toBeNull();
    expect(normalizeUdotSegment(record({ EncodedPolyline: [encode([[51.5, -0.1]])] }))).toBeNull();
    expect(normalizeUdotSegment(null)).toBeNull();
  });
});

describe('UDOT: never stronger than the words UDOT used', () => {
  it('reads a chain or traction restriction as chain law, snow or ice as snow-packed, wet as wet', () => {
    expect(udotSegmentCondition(segment({ Restriction: 'Chains or 4WD required' }))).toBe('chains-required');
    expect(udotSegmentCondition(segment({ Restriction: 'Traction Law in effect' }))).toBe('chains-required');
    expect(udotSegmentCondition(segment({ RoadCondition: 'Snowy' }))).toBe('snow-packed');
    expect(udotSegmentCondition(segment({ RoadCondition: 'Icy' }))).toBe('snow-packed');
    expect(udotSegmentCondition(segment({ RoadCondition: 'Wet' }))).toBe('wet');
    // Words it does not recognize move nothing, and a closure is never inferred.
    expect(udotSegmentCondition(segment({ RoadCondition: 'Closed' }))).toBe('clear');
    expect(udotSegmentCondition(segment({ RoadCondition: 'Dry' }))).toBe('clear');
  });

  it('reports the worst segment on the corridor in UDOT\'s words, attributed and linked, with what it leaves out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    proxy({
      status: 200,
      body: {
        segments: [segment(), segment({ Id: 2102, RoadCondition: 'Snowy', Restriction: 'Chains Required', RoadwayName: 'SR-210 Snowbird to Alta' })],
        sourceTimestamp: NOW.toISOString(),
      },
    });
    const result = await provider().getCorridorStatus('ut210-little-cottonwood', today);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.data).toMatchObject({
      condition: 'chains-required',
      tractionLawInEffect: true,
      agency: 'UDOT',
      closures: [],
      sourceUrl: 'https://udottraffic.utah.gov/',
      sourceName: 'UDOT Traffic',
      scope: 'Road surface and restrictions only. Check UDOT for closures.',
    });
    expect(describeRoadReport(result.data)).toBe('Snowy, Chains Required (SR-210 Snowbird to Alta)');
    expect(result.provenance).toMatchObject({ source: 'live', provider: 'udot' });
    expect(result.provenance.fetchedAt).toBeTruthy();
  });

  it('says "Dry" when UDOT says dry, never clear, open or safe', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    proxy({ status: 200, body: { segments: [segment()] } });
    const result = await provider().getCorridorStatus('ut210-little-cottonwood', today);
    if (result.status !== 'ok') throw new Error('expected a report');
    const text = describeRoadReport(result.data);
    expect(text).toBe('Dry (SR-210 Wasatch Blvd to Alta)');
    expect(text).not.toMatch(/\b(clear|safe|open|unobstructed|passable)\b/i);
  });

  it('ignores an old good report, but still counts an old adverse one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const old = Math.round(NOW.getTime() / 1000) - 8 * 3600;
    proxy({ status: 200, body: { segments: [segment({ LastUpdated: old })] } });
    const stale = await provider().getCorridorStatus('ut210-little-cottonwood', today);
    if (stale.status !== 'ok') throw new Error('expected a report');
    expect(stale.data.reported).toBe(false);
    expect(describeRoadReport(stale.data)).toBe('Nothing reported on this route right now');

    clearProviderCaches();
    proxy({ status: 200, body: { segments: [segment({ LastUpdated: old, RoadCondition: 'Snowy' })] } });
    const adverse = await provider().getCorridorStatus('ut210-little-cottonwood', today);
    if (adverse.status !== 'ok') throw new Error('expected a report');
    expect(adverse.data.condition).toBe('snow-packed');
  });

  it('matches by route and place: Big Cottonwood is not reported from a Little Cottonwood segment', async () => {
    proxy({ status: 200, body: { segments: [segment({ RoadCondition: 'Snowy' })] } });
    const result = await provider().getCorridorStatus('ut190-big-cottonwood', today);
    expect(result).toMatchObject({ status: 'unavailable' });
  });

  it('is not connected until the server has a UDOT key, and says so in the app\'s own words', async () => {
    proxy({ status: 503, body: { error: 'UDOT_API_KEY is not configured on this server.', notConfigured: true } });
    const result = await new RoadReportsProvider({ udot: provider() }).getCorridorStatus('ut210-little-cottonwood', today);
    expect(result).toMatchObject({ status: 'unavailable', reason: 'Utah road reports (UDOT) are not connected yet.' });
  });

  it('a UDOT failure makes only Utah corridors unavailable, and never shows the server error', async () => {
    proxy({ status: 502, body: { error: 'UDOT road conditions returned 500' } });
    const result = await provider().getCorridorStatus('ut210-little-cottonwood', today);
    expect(result).toMatchObject({ status: 'unavailable', reason: 'UDOT did not answer just now.' });
  });

  it('does not report a future day', async () => {
    const fetchSpy = proxy({ status: 200, body: { segments: [segment()] } });
    const result = await provider().getCorridorStatus('ut210-little-cottonwood', makeContext('2026-12-14', TODAY, at(6)));
    expect(result.status).toBe('unavailable');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('covers every Utah corridor, and no corridor outside Utah', async () => {
    const { CORRIDOR_REGION } = await import('@/data/corridors');
    const { UDOT_ROUTES } = await import('./udotRoad');
    const utah = Object.entries(CORRIDOR_REGION)
      .filter(([, region]) => region === 'wasatch' || region === 'southern-utah')
      .map(([id]) => id)
      .sort();
    expect(Object.keys(UDOT_ROUTES).sort()).toEqual(utah);
  });
});
