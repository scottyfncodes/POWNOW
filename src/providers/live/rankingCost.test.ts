import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS, findOrigin } from '@/data/origins';
import { at } from '@/domain/time';
import { projectRange } from '@/engine/future';
import { ADAPTIVE_POLICY, recommend } from '@/engine/plan';
import { mountainsInReach, resolveAccessRoutes } from '@/engine/routing';
import { MAX_BATCH_ROUTES } from '../../../server/index.mjs';
import { createDemoRegistry, createLiveRegistry } from '@/providers';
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
  const contenderRequests: { contenders: unknown[] }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/travel-curves')) curveRequests.push(JSON.parse(String(init?.body)));
      if (String(url).endsWith('/api/contender-curves')) {
        contenderRequests.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ upstream: { kind: 'daily_budget_reached', pool: 'today' } }), { status: 503 });
      }
      return new Response('{}', { status: 404 });
    }),
  );
  return { curveRequests, contenderRequests };
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearProviderCaches();
});

describe('routing cost of a screen', () => {
  it('ranks Denver on estimates and asks live curves for a few contenders only, in one request', async () => {
    const { curveRequests, contenderRequests } = stubProxy();
    // Live routing on demo conditions, so the field has callable days to choose contenders from.
    const live = createLiveRegistry({ trafficApiBaseUrl: '' });
    const registry = { ...createDemoRegistry(), traffic: live.traffic, contenders: live.contenders };
    const recommendation = await recommend(registry, { mountains: MOUNTAINS, origin: findOrigin('denver'), date: TODAY, today: TODAY, now: at(5, 30) });
    expect(curveRequests).toHaveLength(0);
    // Refused, so no second round: one request for at most the first round's contenders.
    expect(contenderRequests).toHaveLength(1);
    expect(contenderRequests[0]!.contenders.length).toBeLessThanOrEqual(ADAPTIVE_POLICY.firstRound);
    // The field stays on the estimate, every mountain alike, and says why.
    expect(recommendation.routing).toMatchObject({ live: 0, reason: TRAFFIC_PAUSED_REASON });
    expect(recommendation.all.filter((plan) => plan.departure).every((plan) => plan.travelBasis === 'estimate')).toBe(true);
  });

  it('projects a week without a single Google request', async () => {
    const { curveRequests, contenderRequests } = stubProxy();
    const registry = withoutLiveTraffic(createLiveRegistry({ trafficApiBaseUrl: '' }), RANGE_TRAFFIC_REASON);
    const dates = ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
    await projectRange(registry, { mountains: MOUNTAINS, origin: findOrigin('denver'), dates, today: TODAY, now: at(6, 0) });
    expect(curveRequests).toHaveLength(0);
    expect(contenderRequests).toHaveLength(0);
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
