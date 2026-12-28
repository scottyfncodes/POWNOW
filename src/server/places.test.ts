import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findPlaces, placesFromCensus, splitTown } from '../../server/places.mjs';

const isWest = (point: { lat: number; lon: number }) => point.lat >= 30 && point.lat <= 46 && point.lon >= -125 && point.lon <= -100;
const town = (name: string, admin1: string, latitude: number, longitude: number, population?: number, feature_code = 'PPL') => ({ name, admin1, latitude, longitude, population, feature_code });
/** The Open-Meteo answer for "Frisco" and the Census answer for a Denver address, trimmed, from 2026-12-28. */
const FRISCOS = [
  town('Frisco', 'Texas', 33.15067, -96.82361, 154407),
  town('Frisco', 'Colorado', 39.57443, -106.09752, 3035),
  town('Frisco', 'North Carolina', 35.23518, -75.62849, 200),
  town('Frisco', 'Alabama', 31.43655, -87.40193),
];
const BROADWAY = {
  result: {
    addressMatches: [
      {
        matchedAddress: '1600 W 38TH AVE, DENVER, CO, 80202',
        coordinates: { x: -104.987337, y: 39.742009 },
        addressComponents: { city: 'DENVER', state: 'CO', zip: '80202' },
      },
    ],
  },
};
const search = (query: string, results: unknown[]) => {
  const fetchJson = vi.fn(async (_url: string) => ({ results }) as unknown);
  return findPlaces(query, { fetchJson, isWest }).then((places) => ({ places, labels: places.map((p) => p.label), url: new URL(fetchJson.mock.calls[0]![0]), calls: fetchJson.mock.calls.length }));
};

describe('splitTown', () => {
  it.each([
    ['Bishop, CA', 'Bishop', 'California'],
    ['salt lake city utah', 'salt lake city', 'Utah'],
    ['Charleston West Virginia', 'Charleston', 'West Virginia'],
    ['Santa Fe NM', 'Santa Fe', 'New Mexico'],
    ['Colorado Springs', 'Colorado Springs', null],
    ['Leadville', 'Leadville', null],
    ['Utah', 'Utah', null],
  ])('%s → %s in %s', (query, name, state) => {
    expect(splitTown(query)).toEqual({ town: name, state });
  });
});

describe('findPlaces', () => {
  it('offers every town of the name, the mountain West first, and drops the specks', async () => {
    expect((await search('Frisco', FRISCOS)).labels).toEqual(['Frisco, CO', 'Frisco, TX', 'Frisco, NC']);
  });

  it('takes the state someone typed', async () => {
    const { labels, url } = await search('Frisco, TX', FRISCOS);
    expect(labels).toEqual(['Frisco, TX']);
    expect(url.searchParams.get('name')).toBe('Frisco');
  });

  it('does not ask which Denver', async () => {
    const denvers = [town('Denver', 'Colorado', 39.73915, -104.9847, 729019, 'PPLA'), town('Denver', 'Pennsylvania', 40.2, -76.1, 3875), town('Denver City', 'Texas', 32.9, -102.8, 4864)];
    expect((await search('denver', denvers)).labels).toEqual(['Denver, CO']);
  });

  it('knows a town from the peak and the airport named after it', async () => {
    const bishops = [town('Bishop Peak', 'California', 35.3, -120.7, undefined, 'MT'), town('Bishop', 'California', 37.36354, -118.39511, 3806), town('Bishop Airport', 'California', 37.3, -118.3, undefined, 'AIRP')];
    expect((await search('Bishop, CA', bishops)).labels).toEqual(['Bishop, CA']);
  });

  it('looks a ZIP up as a ZIP, however it was typed', async () => {
    const breck = [town('Breckenridge', 'Colorado', 39.48165, -106.03835, 4896)];
    for (const query of ['80424', 'Breckenridge, CO 80424', '80424-1234']) {
      const { labels, url } = await search(query, breck);
      expect(labels).toEqual(['Breckenridge, CO 80424']);
      expect(url.searchParams.get('name')).toBe('80424');
    }
  });

  it('tries the whole name when the state in it was not one', async () => {
    const fetchJson = vi.fn(async (url: string) => (url.includes('name=Fort+Washington') ? { results: [town('Fort Washington', 'Pennsylvania', 40.1, -75.2, 5446)] } : {}));
    expect((await findPlaces('Fort Washington', { fetchJson, isWest })).map((p) => p.label)).toEqual(['Fort Washington, PA']);
  });

  it('sends a street address to the Census, and reads its capitals', async () => {
    const fetchJson = vi.fn(async (_url: string) => BROADWAY as unknown);
    expect(await findPlaces('1600 w 38th ave denver', { fetchJson, isWest })).toEqual([
      { name: 'Denver', label: '1600 W 38th Ave, Denver, CO 80202', lat: 39.742009, lon: -104.987337, exact: true },
    ]);
    expect(new URL(fetchJson.mock.calls[0]![0]).host).toBe('geocoding.geo.census.gov');
  });

  it('answers a shape it does not know with nothing', async () => {
    expect(placesFromCensus({ result: { addressMatches: [{ matchedAddress: 'X' }] } })).toEqual([]);
    expect(placesFromCensus(null)).toEqual([]);
    expect((await search('Vail', [{ name: 'Vail' }])).places).toEqual([]);
  });
});

describe('POST /api/places', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  async function router(upstream: () => Response) {
    const fetchSpy = vi.fn(async (_url: string) => upstream());
    vi.stubGlobal('fetch', fetchSpy);
    const { handleRequest } = await import('../../server/index.mjs');
    const post = async (body: unknown, path = '/api/places') => {
      const req = Object.assign(Readable.from([]), { method: 'POST', url: path, headers: { host: 'localhost' }, body, socket: { remoteAddress: '127.0.0.1' } });
      const sent = { status: 0, headers: {} as Record<string, string>, text: '' };
      const res = {
        writeHead: (status: number, headers: Record<string, string>) => Object.assign(sent, { status, headers }),
        setHeader() {},
        end: (chunk?: string) => (sent.text = chunk ?? ''),
      };
      await handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse);
      return { ...sent, json: JSON.parse(sent.text) };
    };
    return { post, fetchSpy };
  }

  it('answers with places and lets nothing cache them', async () => {
    const { post } = await router(() => Response.json({ results: FRISCOS }));
    const answer = await post({ query: '  Frisco,   CO ' });
    expect(answer.json.places).toEqual([{ name: 'Frisco', label: 'Frisco, CO', lat: 39.57443, lon: -106.09752, exact: false }]);
    expect(answer.headers['Cache-Control']).toBe('no-store');
  });

  it('refuses what is not an address without asking anyone', async () => {
    const { post, fetchSpy } = await router(() => Response.json({}));
    for (const body of [null, {}, { query: 7 }, { query: ' a ' }, { query: 'x'.repeat(141) }, 'not json']) expect((await post(body)).status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('says the lookup is down without repeating the address', async () => {
    const { post } = await router(() => new Response('', { status: 500 }));
    const answer = await post({ query: '1600 Broadway, Denver' });
    expect(answer.status).toBe(502);
    expect(answer.text).not.toContain('Broadway');
  });

  it('counts lookups apart from the feeds, and says when to come back', async () => {
    const { post } = await router(() => Response.json({ results: [] }));
    for (let i = 0; i < 120; i += 1) await post({}, '/api/nothing-here');
    expect((await post({}, '/api/nothing-here')).status).toBe(429);
    expect((await post({ query: 'Vail' })).status).toBe(200);
    for (let i = 0; i < 20; i += 1) await post({ query: 'Vail' });
    const refused = await post({ query: 'Vail' });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers['Retry-After'])).toBeGreaterThan(0);
  });
});
