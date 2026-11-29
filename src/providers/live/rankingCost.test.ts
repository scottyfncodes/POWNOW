import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS, findOrigin, gpsOrigin } from '@/data/origins';
import { at } from '@/domain/time';
import { projectRange } from '@/engine/future';
import { recommend } from '@/engine/plan';
import { mountainsInReach, resolveAccessRoutes } from '@/engine/routing';
import { MAX_BATCH_ROUTES } from '../../../server/index.mjs';
import { createDemoRegistry, createLiveRegistry } from '@/providers';
import { clearProviderCaches } from './fetchCache';

/**
 * What a screen costs in Google routing, counted at the network boundary. Estimate-first: no default
 * ranking, today's, a planned day's, a GPS start's or a week's, asks Google anything.
 */
const TODAY = '2026-12-04';
const GOOGLE = /travel-curve|contender-curves|route-preview|googleapis/;

function countGoogle() {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (GOOGLE.test(String(url))) calls.push(String(url));
      return new Response('{}', { status: 404 });
    }),
  );
  return calls;
}

/** Live routing on demo conditions, so every mountain has a callable day to rank. */
const liveRouting = () => ({ ...createDemoRegistry(), traffic: createLiveRegistry({ trafficApiBaseUrl: '' }).traffic });

afterEach(() => {
  vi.unstubAllGlobals();
  clearProviderCaches();
});

describe('Google routing cost of a screen: none by default', () => {
  it('ranks Denver today on the route estimate with no Google request, every drive labelled an estimate', async () => {
    const google = countGoogle();
    const recommendation = await recommend(liveRouting(), { mountains: MOUNTAINS, origin: findOrigin('denver'), date: TODAY, today: TODAY, now: at(5, 30) });
    expect(google).toEqual([]);
    const timed = recommendation.all.filter((plan) => plan.departure);
    expect(timed.length).toBeGreaterThan(5);
    expect(timed.every((plan) => plan.travelBasis === 'estimate')).toBe(true);
    expect(timed.every((plan) => plan.caveats.some((caveat) => /estimated .* not live traffic/i.test(caveat)))).toBe(true);
  });

  it('plans another day, and a GPS start, without a Google request', async () => {
    const google = countGoogle();
    await recommend(liveRouting(), { mountains: MOUNTAINS, origin: findOrigin('salt-lake-city'), date: '2026-12-06', today: TODAY, now: at(6, 0) });
    await recommend(liveRouting(), { mountains: MOUNTAINS, origin: gpsOrigin(39.75, -105.22), date: TODAY, today: TODAY, now: at(7, 0) });
    expect(google).toEqual([]);
  });

  it('projects a week without a single Google request', async () => {
    const google = countGoogle();
    const dates = ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
    await projectRange(liveRouting(), { mountains: MOUNTAINS, origin: findOrigin('denver'), dates, today: TODAY, now: at(6, 0) });
    expect(google).toEqual([]);
  });

  it("would still fit every starting city's whole ranking in one proxy request (kept for the optional check)", () => {
    for (const origin of ORIGINS) {
      const routes = mountainsInReach(MOUNTAINS, origin).reduce((n, mountain) => n + resolveAccessRoutes(mountain, origin).length, 0);
      expect(routes * 2, origin.id).toBeLessThanOrEqual(MAX_BATCH_ROUTES);
    }
    expect(MOUNTAINS.length * 2).toBeLessThanOrEqual(MAX_BATCH_ROUTES);
  });
});
