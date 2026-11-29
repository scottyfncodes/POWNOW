import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS, findOrigin } from '@/data/origins';
import { at } from '@/domain/time';
import { projectRange } from '@/engine/future';
import { recommend } from '@/engine/plan';
import { mountainsInReach, resolveAccessRoutes } from '@/engine/routing';
import { MAX_BATCH_ROUTES } from '../../../server/index.mjs';
import { createLiveRegistry } from '@/providers';
import { clearProviderCaches } from './fetchCache';
import { TRAFFIC_PAUSED_REASON } from './googleRoutesTraffic';
import { RANGE_TRAFFIC_REASON, withoutLiveTraffic } from './unavailable';

/**
 * What one screen costs in Google routing, counted at the proxy boundary: a ranking is one request
 * holding every route-direction, and a range spends nothing.
 */
const TODAY = '2026-12-04';

function stubProxy() {
  const curveRequests: { routes: unknown[] }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/travel-curves')) {
        curveRequests.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ upstream: { kind: 'daily_budget_reached', pool: 'today' } }), { status: 503 });
      }
      return new Response('{}', { status: 404 });
    }),
  );
  return curveRequests;
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearProviderCaches();
});

describe('routing cost of a screen', () => {
  it("ranks Denver's whole field with one traffic request, and an unaffordable one leaves every mountain alike", async () => {
    const curveRequests = stubProxy();
    const registry = createLiveRegistry({ trafficApiBaseUrl: '' });
    const recommendation = await recommend(registry, { mountains: MOUNTAINS, origin: findOrigin('denver'), date: TODAY, today: TODAY, now: at(5, 30) });
    expect(curveRequests).toHaveLength(1);
    // Out and back on every access route of every mountain ranked.
    const routes = recommendation.all.reduce((n, plan) => n + resolveAccessRoutes(plan.mountain, findOrigin('denver')).length, 0);
    expect(curveRequests[0]!.routes.length).toBe(routes * 2);
    expect(recommendation.all.every((plan) => plan.departure === null)).toBe(true);
    expect(new Set(recommendation.all.map((plan) => plan.timingNote))).toEqual(new Set([TRAFFIC_PAUSED_REASON]));
  });

  it('projects a week without a single traffic request', async () => {
    const curveRequests = stubProxy();
    const registry = withoutLiveTraffic(createLiveRegistry({ trafficApiBaseUrl: '' }), RANGE_TRAFFIC_REASON);
    const dates = ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
    await projectRange(registry, { mountains: MOUNTAINS, origin: findOrigin('denver'), dates, today: TODAY, now: at(6, 0) });
    expect(curveRequests).toHaveLength(0);
  });

  it("fits every starting city's whole ranking in one request the proxy accepts", () => {
    for (const origin of ORIGINS) {
      const routes = mountainsInReach(MOUNTAINS, origin).reduce((n, mountain) => n + resolveAccessRoutes(mountain, origin).length, 0);
      expect(routes * 2, origin.id).toBeLessThanOrEqual(MAX_BATCH_ROUTES);
    }
    // A GPS start has one route a mountain, and at most every mountain in reach.
    expect(MOUNTAINS.length * 2).toBeLessThanOrEqual(MAX_BATCH_ROUTES);
  });
});
