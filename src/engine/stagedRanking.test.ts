import { describe, expect, it, vi } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { findOrigin, ORIGINS } from '@/data/origins';
import type { TravelCurve } from '@/domain/conditions';
import type { Origin } from '@/domain/mountain';
import { ok } from '@/domain/provenance';
import { at, type MinuteOfDay } from '@/domain/time';
import { createDemoRegistry } from '@/providers/demo';
import { DemoTrafficProvider } from '@/providers/demo/traffic';
import { EstimateTrafficProvider } from '@/providers/live/estimateTraffic';
import type { ContenderRequest, ContenderTrafficProvider, ProviderContext, ProviderRegistry } from '@/providers/types';
import { recommend } from './plan';

/**
 * Staged ranking: every mountain on the app's own route estimate first, then live curves for the best
 * few. "Live" here is the demo traffic model (storms, incidents, weekend surges), which the estimate
 * knows nothing about, sampled on the server's live grid: 4 departures out, 4 back.
 */

/** The live contender grid (server/index.mjs CONTENDER_*_MINUTES). */
const OUT = [300, 360, 420, 480];
const BACK = [780, 900, 960, 1020];
/** The full curve production used to buy for every mountain before staging: 9 out, 11 back. */
const FULL_OUT = [240, 270, 300, 330, 360, 390, 420, 450, 480];
const FULL_BACK = [630, 660, 690, 780, 810, 840, 870, 900, 960, 1020, 1080];

/** A curve sampled where the server would sample it: future grid points, plus "now" when any are past. */
function onLiveGrid(full: TravelCurve, grid: number[], now: MinuteOfDay | null): TravelCurve {
  const near = (minute: number) =>
    full.samples.reduce((best, sample) => (Math.abs(sample.departure - minute) < Math.abs(best.departure - minute) ? sample : best));
  const ahead = now === null ? grid : grid.filter((minute) => minute > now + 2);
  const points = ahead.length < grid.length && now !== null ? [now, ...ahead] : ahead;
  return { ...full, samples: points.map((minute) => ({ ...near(minute), departure: minute })) };
}

/** Stage two backed by "real" traffic, granting at most `budget` contenders. Records what it was asked. */
function liveFrom(truth: DemoTrafficProvider, budget: number, failIndex: number | null = null) {
  const asked: { origin: { lat: number; lon: number }; mountains: string[] }[] = [];
  const provider: ContenderTrafficProvider = {
    id: 'google-routes',
    async getContenderCurves(origin, contenders: ContenderRequest[], context: ProviderContext) {
      asked.push({ origin, mountains: contenders.map((c) => c.mountain.id) });
      const granted = Math.min(budget, contenders.length);
      const now = context.horizonDays === 0 ? context.now : null;
      const curves = await Promise.all(
        contenders.map(async ({ route }, i) => {
          if (i >= granted || i === failIndex) return null;
          const out = await truth.getTravelCurve(route, 'outbound', context);
          const back = await truth.getTravelCurve(route, 'return', context);
          if (out.status !== 'ok' || back.status !== 'ok') return null;
          const provenance = { source: 'live' as const, observation: 'forecast' as const, confidence: 'high' as const, provider: 'google-routes', horizonDays: context.horizonDays };
          return { outbound: ok(onLiveGrid(out.data, OUT, now), provenance), inbound: ok(onLiveGrid(back.data, BACK, now), provenance) };
        }),
      );
      return { granted, curves, reason: granted < contenders.length ? 'budget' : null };
    },
  };
  return { provider, asked };
}

/** Full-curve truth: the demo model's traffic, sampled on the full grid production bought for every mountain. */
function fullCurves(): ProviderRegistry {
  const demo = createDemoRegistry();
  const model = new DemoTrafficProvider();
  return {
    ...demo,
    traffic: {
      id: 'full-grid',
      async getTravelCurve(route, direction, context) {
        const curve = await model.getTravelCurve(route, direction, context);
        if (curve.status !== 'ok') return curve;
        const now = context.horizonDays === 0 ? context.now : null;
        return { ...curve, data: onLiveGrid(curve.data, direction === 'outbound' ? FULL_OUT : FULL_BACK, now) };
      },
    },
  };
}

function staged(budget: number, failIndex: number | null = null): { registry: ProviderRegistry; asked: ReturnType<typeof liveFrom>['asked'] } {
  const demo = createDemoRegistry();
  const live = liveFrom(new DemoTrafficProvider(), budget, failIndex);
  const estimate = new EstimateTrafficProvider();
  const traffic = estimate;
  return { registry: { ...demo, traffic, contenders: live.provider }, asked: live.asked };
}

const DAY = '2027-01-16'; // a Saturday
const options = (origin: Origin, date = DAY, now: MinuteOfDay = at(5, 30), liveContenders?: number) => ({
  mountains: MOUNTAINS,
  origin,
  date,
  today: date,
  now,
  ...(liveContenders === undefined ? {} : { liveContenders }),
});

describe('staged ranking: estimates for everyone, live curves for the contenders', () => {
  it('re-scores the contenders on live curves and ranks them ahead of the estimated field', async () => {
    const { registry, asked } = staged(3);
    const rec = await recommend(registry, options(findOrigin('denver')));
    // One request, and a second only when the live result left a mountain's estimate in reach of it.
    expect(asked.length).toBeGreaterThanOrEqual(1);
    expect(asked.length).toBeLessThanOrEqual(2);
    const all = asked.flatMap((request) => request.mountains);
    expect(new Set(all).size).toBe(all.length);
    expect(rec.routing.requested).toBe(all.length);
    expect(rec.routing.live).toBe(all.length);
    expect(rec.best.travelBasis).toBe('traffic');
    expect(all).toContain(rec.best.mountain.id);
    // Everyone after the live contenders is on the estimate, and says so.
    const tail = rec.all.slice(rec.routing.live).filter((plan) => plan.departure);
    expect(tail.every((plan) => plan.travelBasis === 'estimate')).toBe(true);
    expect(tail[0]!.caveats.some((caveat) => /estimated/i.test(caveat))).toBe(true);
  });

  it('asks for live curves from a GPS rider\'s own location, and scores the winner on them', async () => {
    const { registry, asked } = staged(3);
    const golden: Origin = { ...findOrigin('denver'), id: 'gps', name: 'Your location', shortName: 'you', coordinates: { lat: 39.7555, lon: -105.2211 } };
    const rec = await recommend(registry, options(golden));
    expect(asked[0]!.origin).toEqual(golden.coordinates);
    expect(rec.best.travelBasis).toBe('traffic');
  });

  it('gives fewer contenders live curves when the budget says so, best first', async () => {
    const { registry, asked } = staged(1);
    const rec = await recommend(registry, options(findOrigin('denver')));
    expect(rec.routing.live).toBe(1);
    expect(rec.best.mountain.id).toBe(asked[0]!.mountains[0]);
    expect(rec.all.filter((plan) => plan.travelBasis === 'traffic')).toHaveLength(1);
  });

  it('keeps the whole field on estimates if any granted contender came back without a live curve', async () => {
    const { registry } = staged(3, 1);
    const rec = await recommend(registry, options(findOrigin('denver')));
    expect(rec.routing.live).toBe(0);
    expect(rec.routing.reason).toBeTruthy();
    expect(rec.all.filter((plan) => plan.departure).every((plan) => plan.travelBasis === 'estimate')).toBe(true);
  });

  it('asks nothing live when told not to (the map, the range planner)', async () => {
    const { registry, asked } = staged(3);
    const rec = await recommend(registry, options(findOrigin('denver'), DAY, at(5, 30), 0));
    expect(asked).toHaveLength(0);
    expect(rec.routing).toEqual({ requested: 0, live: 0, reason: null });
  });

  it('never lets a mountain with no drive data outrank one that was timed', async () => {
    const demo = createDemoRegistry({ traffic: { failFor: (route) => route.id.includes('breckenridge') || route.id.includes('vail') } });
    const rec = await recommend(demo, options(findOrigin('denver')));
    const ranked = rec.all.filter((plan) => plan.noCall === null && !plan.offSeasonMessage);
    const firstNone = ranked.findIndex((plan) => plan.travelBasis === 'none');
    if (firstNone !== -1) expect(ranked.slice(firstNone).every((plan) => plan.travelBasis === 'none')).toBe(true);
  });
});

describe('the estimate itself', () => {
  it('is deterministic, invents no incidents or road state, and leans on weekends', async () => {
    const estimate = new EstimateTrafficProvider();
    const route = MOUNTAINS.find((m) => m.id === 'breckenridge')!.accessRoutes.find((r) => r.originId === 'denver')!;
    const ctx = (date: string) => ({ date, today: date, now: at(5), horizonDays: 0 });
    const saturday = await estimate.getTravelCurve(route, 'outbound', ctx('2027-01-16'));
    const again = await estimate.getTravelCurve(route, 'outbound', ctx('2027-01-16'));
    const tuesday = await estimate.getTravelCurve(route, 'outbound', ctx('2027-01-19'));
    expect(saturday).toEqual(again);
    if (saturday.status !== 'ok' || tuesday.status !== 'ok') throw new Error('estimate failed');
    expect(saturday.data.incidents).toEqual([]);
    expect(saturday.data.roadCondition).toBeNull();
    const at7 = (curve: TravelCurve) => curve.samples.find((s) => s.departure === at(7))!.durationMinutes;
    expect(at7(saturday.data)).toBeGreaterThan(at7(tuesday.data));
    expect(Math.min(...saturday.data.samples.map((s) => s.durationMinutes))).toBeGreaterThanOrEqual(route.freeFlowMinutes);
  });
});

/**
 * The acceptance test: across every starting city and a season of days, how much worse is the staged
 * pick than the full-curve winner, both scored on full curves (regret)? Required: at least 95% within
 * 0.2 points, at least 99% within 0.5, none worse than 1.0. Exact-winner agreement is printed for the
 * record only: near-ties make it noisy (two full-curve rankings at different sample densities agree
 * only 77% of the time). src/engine/contenderEval.test.ts breaks this down by day type and held-out days.
 */
describe('agreement with full-curve rankings', () => {
  const DAYS = ['2026-12-12', '2026-12-16', '2026-12-26', '2027-01-02', '2027-01-09', '2027-01-13', '2027-01-18', '2027-01-30', '2027-02-06', '2027-02-10', '2027-02-15', '2027-03-06'];
  const NOWS = [at(5, 30), at(7, 0)];

  it('keeps regret inside the targets with the default contender policy', async () => {
    const truth = fullCurves();
    const three = staged(3).registry;
    const one = staged(1).registry;
    let scenarios = 0;
    let agree3 = 0;
    let agree1 = 0;
    let inContenders = 0;
    let within01 = 0;
    let within02 = 0;
    let within05 = 0;
    let worst = 0;
    const misses: string[] = [];
    for (const origin of ORIGINS) {
      for (const date of DAYS) {
        for (const now of NOWS) {
          const full = await recommend(truth, options(origin, date, now, 0));
          if (full.noneConfirmedOpen) continue;
          const s3 = await recommend(three, options(origin, date, now));
          const s1 = await recommend(one, options(origin, date, now));
          scenarios += 1;
          if (s3.best.mountain.id === full.best.mountain.id) agree3 += 1;
          // Regret: how much worse the staged pick is than the full-curve winner, both scored on full curves.
          const pickedOnFull = full.all.find((plan) => plan.mountain.id === s3.best.mountain.id);
          const regret = pickedOnFull ? Math.max(0, full.best.score.score - pickedOnFull.score.score) : 10;
          worst = Math.max(worst, regret);
          if (regret <= 0.1 + 1e-9) within01 += 1;
          if (regret <= 0.2 + 1e-9) within02 += 1;
          if (regret <= 0.5 + 1e-9) within05 += 1;
          else misses.push(`${origin.id} ${date} ${now}: full ${full.best.mountain.id} ${full.best.score.score}, staged ${s3.best.mountain.id} ${s3.best.score.score}`);
          if (s1.best.mountain.id === full.best.mountain.id) agree1 += 1;
          if (s3.all.slice(0, s3.routing.live).some((plan) => plan.mountain.id === full.best.mountain.id)) inContenders += 1;
        }
      }
    }
    const rate3 = agree3 / scenarios;
    const rate1 = agree1 / scenarios;
    // Printed for the record: the PR quotes these numbers.
    console.info(
      `[agreement] scenarios ${scenarios}; 3 live contenders: ${(rate3 * 100).toFixed(1)}% same winner, ` +
        `full-curve winner among the live contenders ${((inContenders / scenarios) * 100).toFixed(1)}%; ` +
        `leader only: ${(rate1 * 100).toFixed(1)}% same winner; ` +
        `staged pick within 0.1 of the full-curve winner ${((within01 / scenarios) * 100).toFixed(1)}%, within 0.2 ${((within02 / scenarios) * 100).toFixed(1)}%, within 0.5 ${((within05 / scenarios) * 100).toFixed(1)}%, worst ${worst.toFixed(1)}` + (misses.length ? `\n  misses:\n  ${misses.slice(0, 12).join('\n  ')}` : ''),
    );
    expect(scenarios).toBeGreaterThan(300);
    expect(within02 / scenarios).toBeGreaterThanOrEqual(0.95);
    expect(within05 / scenarios).toBeGreaterThanOrEqual(0.99);
    expect(worst).toBeLessThanOrEqual(1.0);
  }, 600_000);
});

// Keep vi referenced for consistency with the suite's other files that spy.
void vi;

describe('the estimate never offers a departure already behind us', () => {
  it('starts today\'s curve at "now", the way the live curve does, and leaves a future day whole', async () => {
    const estimate = new EstimateTrafficProvider();
    const route = MOUNTAINS.find((m) => m.id === 'breckenridge')!.accessRoutes.find((r) => r.originId === 'denver')!;
    const today = await estimate.getTravelCurve(route, 'outbound', { date: '2027-01-16', today: '2027-01-16', now: at(7, 0), horizonDays: 0 });
    const tomorrow = await estimate.getTravelCurve(route, 'outbound', { date: '2027-01-17', today: '2027-01-16', now: at(7, 0), horizonDays: 1 });
    if (today.status !== 'ok' || tomorrow.status !== 'ok') throw new Error('estimate failed');
    expect(today.data.samples[0]!.departure).toBe(at(7, 0));
    expect(today.data.samples.every((s) => s.departure >= at(7, 0))).toBe(true);
    expect(today.data.truncatedToNow).toBe(true);
    expect(tomorrow.data.samples[0]!.departure).toBeLessThan(at(7, 0));
  });
});
