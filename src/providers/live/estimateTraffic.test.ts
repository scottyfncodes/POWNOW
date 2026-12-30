import { describe, expect, it } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { findOrigin } from '@/data/origins';
import type { TravelCurve } from '@/domain/conditions';
import { ok, unavailable } from '@/domain/provenance';
import type { RoadCondition } from '@/domain/conditions';
import type { RoadStatus } from '@/domain/road';
import { at } from '@/domain/time';
import { loadDayInputs, makeContext } from '@/engine/inputs';
import { buildPlan, recommend } from '@/engine/plan';
import { createDemoRegistry } from '@/providers/demo';
import type { ProviderRegistry, RoadConditionProvider } from '@/providers/types';
import { EstimateTrafficProvider } from './estimateTraffic';

const SATURDAY = '2027-01-16';
const TUESDAY = '2027-01-19';
const breck = MOUNTAINS.find((m) => m.id === 'breckenridge')!;
const route = breck.accessRoutes.find((r) => r.originId === 'denver')!;
const ctx = (date: string, now = at(5)) => ({ date, today: date, now, horizonDays: 0 });
const at7 = (curve: TravelCurve) => curve.samples.find((s) => s.departure === at(7))!.durationMinutes;

/** CDOT, as the engine sees it, reporting one condition on every corridor (or down). */
function roads(condition: RoadCondition | 'down'): RoadConditionProvider {
  return {
    id: 'cotrip',
    async getCorridorStatus(corridorId) {
      if (condition === 'down') return unavailable('cotrip', 'CDOT did not answer.');
      const status: RoadStatus = { corridorId, condition, closures: [], tractionLawInEffect: condition === 'chains-required', sourceTimestamp: '2027-01-16T12:00:00Z', source: 'CDOT' };
      return ok(status, { source: 'live', observation: 'observed', confidence: 'high', provider: 'cotrip', horizonDays: 0 });
    },
  };
}
const registry = (condition: RoadCondition | 'down'): ProviderRegistry => ({ ...createDemoRegistry(), traffic: new EstimateTrafficProvider(), roads: roads(condition) });

describe('the route estimate', () => {
  it('is deterministic, invents no incidents or road state, leans on weekends, and never beats free flow', async () => {
    const estimate = new EstimateTrafficProvider();
    const saturday = await estimate.getTravelCurve(route, 'outbound', ctx(SATURDAY));
    const again = await estimate.getTravelCurve(route, 'outbound', ctx(SATURDAY));
    const tuesday = await estimate.getTravelCurve(route, 'outbound', ctx(TUESDAY));
    expect(saturday).toEqual(again);
    if (saturday.status !== 'ok' || tuesday.status !== 'ok') throw new Error('estimate failed');
    expect(saturday.data.incidents).toEqual([]);
    expect(saturday.data.roadCondition).toBeNull();
    expect(at7(saturday.data)).toBeGreaterThan(at7(tuesday.data));
    expect(Math.min(...saturday.data.samples.map((s) => s.durationMinutes))).toBeGreaterThanOrEqual(route.freeFlowMinutes);
  });

  it('is labelled an estimate, never live or demo, and says it is not live traffic', async () => {
    const result = await new EstimateTrafficProvider().getTravelCurve(route, 'outbound', ctx(SATURDAY));
    if (result.status !== 'ok') throw new Error('estimate failed');
    expect(result.provenance).toMatchObject({ source: 'estimate', provider: 'route-estimate', confidence: 'low' });
    expect(result.provenance.attribution).toMatch(/not live traffic/i);
  });
});

describe('storm days: the estimate takes the road report into account', () => {
  const drive = async (condition: RoadCondition | 'down') => {
    const inputs = await loadDayInputs(registry(condition), breck, findOrigin('denver'), makeContext(SATURDAY, SATURDAY, at(5)));
    if (inputs.outbound.status !== 'ok') throw new Error('no estimate');
    return { inputs, minutes: at7(inputs.outbound.data), condition: inputs.outbound.data.roadCondition };
  };

  it('adds the route\'s storm penalty as CDOT reports worse roads, and nothing on clear pavement', async () => {
    const clear = await drive('clear');
    const wet = await drive('wet');
    const packed = await drive('snow-packed');
    const chains = await drive('chains-required');
    expect(wet.minutes).toBeGreaterThan(clear.minutes);
    expect(packed.minutes).toBeGreaterThan(wet.minutes);
    expect(chains.minutes).toBeGreaterThan(packed.minutes);
    expect(packed.condition).toBe('snow-packed');
  });

  it('degrades gracefully when CDOT is down: the forecast stands in for the report, still ranked and still labelled', async () => {
    const down = await drive('down');
    const clear = await drive('clear');
    // It is snowing in this day's forecast: with no report to say otherwise, the drive is not timed as dry.
    expect(down.minutes).toBeGreaterThan(clear.minutes);
    const plan = buildPlan(down.inputs);
    expect(plan.travelBasis).toBe('estimate');
    expect(plan.departure).not.toBeNull();
    const rec = await recommend(registry('down'), { mountains: MOUNTAINS, origin: findOrigin('denver'), date: SATURDAY, today: SATURDAY, now: at(5) });
    expect(rec.all.filter((p) => p.departure).length).toBeGreaterThan(5);
  });

  it('on a storm day, ranks a mountain behind its snowed-in corridor below the same day on clear roads', async () => {
    const options = { mountains: MOUNTAINS, origin: findOrigin('denver'), date: SATURDAY, today: SATURDAY, now: at(5) };
    const clear = await recommend(registry('clear'), options);
    const storm = await recommend(registry('chains-required'), options);
    const score = (rec: typeof clear) => rec.all.find((p) => p.mountain.id === 'breckenridge')!.score.raw;
    expect(score(storm)).toBeLessThan(score(clear));
  });
});
