import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS } from '@/data/origins';
import type { TravelCurve } from '@/domain/conditions';
import { addDays, type DateKey } from '@/domain/dates';
import type { Origin } from '@/domain/mountain';
import type { SkiDayPlan } from '@/domain/plan';
import { ok } from '@/domain/provenance';
import { at, type MinuteOfDay } from '@/domain/time';
import { createDemoRegistry } from '@/providers/demo';
import { DemoTrafficProvider } from '@/providers/demo/traffic';
import { createRng, hashSeed } from '@/lib/random';
import { EstimateTrafficProvider } from '@/providers/live/estimateTraffic';
import type { ContenderRequest, ContenderTrafficProvider, ProviderContext, ProviderRegistry } from '@/providers/types';
import { makeContext } from './inputs';
import { ADAPTIVE_POLICY, type ContenderPolicy, FIXED_POLICY, recommend, uncertaintyBand } from './plan';
import { resolveAccessRoutes } from './routing';

/**
 * Track B evaluation: staged rankings against full-curve rankings, by regret (how many points worse the
 * staged pick scores on full curves than the full-curve winner), by day type, on tuning and held-out days.
 *
 * "Truth" is the demo traffic model (storms, road state, incidents, demand) sampled on the full 9 + 11
 * grid. The estimate knows the corridors, the rush shape and CDOT's road report, not incidents or the
 * day's demand. Run with POWNOW_EVAL=<output.json>.
 */
const CONTENDER_GRID = process.env.POWNOW_EVAL_CONTENDER_GRID ?? 'short';
const OUT = CONTENDER_GRID === 'full' ? [240, 270, 300, 330, 360, 390, 420, 450, 480] : [300, 360, 420, 480];
const BACK = CONTENDER_GRID === 'full' ? [630, 660, 690, 780, 810, 840, 870, 900, 960, 1020, 1080] : CONTENDER_GRID === 'six' ? [660, 780, 900, 960, 1020, 1080] : [780, 900, 960, 1020];
const FULL_OUT = [240, 270, 300, 330, 360, 390, 420, 450, 480];
const FULL_BACK = [630, 660, 690, 780, 810, 840, 870, 900, 960, 1020, 1080];

function onGrid(full: TravelCurve, grid: number[], now: MinuteOfDay | null): TravelCurve {
  const near = (minute: number) =>
    full.samples.reduce((best, s) => (Math.abs(s.departure - minute) < Math.abs(best.departure - minute) ? s : best));
  const ahead = now === null ? grid : grid.filter((minute) => minute > now + 2);
  const points = ahead.length < grid.length && now !== null ? [now, ...ahead] : ahead;
  return { ...full, samples: points.map((minute) => ({ ...near(minute), departure: minute })) };
}

const demoModel = new DemoTrafficProvider();
/**
 * Stress mode (POWNOW_EVAL_NOISE = sigma): real traffic the estimate can't see. Each route-direction-day
 * gets its own deviation, a log-normal factor with this sigma that also drifts across the morning, shared
 * by the full-curve reference and the live samples (both are the same "real" traffic).
 */
const NOISE = Number(process.env.POWNOW_EVAL_NOISE ?? 0);
const model: Pick<DemoTrafficProvider, 'getTravelCurve'> = {
  async getTravelCurve(route, direction, context) {
    const curve = await demoModel.getTravelCurve(route, direction, context);
    if (NOISE === 0 || curve.status !== 'ok') return curve;
    const rng = createRng(hashSeed('eval-noise', context.date, route.id, direction));
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next());
    const level = gauss();
    const drift = gauss();
    const samples = curve.data.samples.map((sample) => {
      const t = (sample.departure - 240) / 600;
      const factor = Math.exp(NOISE * (level + 0.5 * drift * t));
      return { ...sample, durationMinutes: Math.max(1, Math.round(sample.durationMinutes * factor)) };
    });
    return { ...curve, data: { ...curve.data, samples } };
  },
};

function truthRegistry(): ProviderRegistry {
  const demo = createDemoRegistry();
  return {
    ...demo,
    traffic: {
      id: 'full-grid',
      async getTravelCurve(route, direction, context) {
        const curve = await model.getTravelCurve(route, direction, context);
        if (curve.status !== 'ok') return curve;
        const now = context.horizonDays === 0 ? context.now : null;
        return { ...curve, data: onGrid(curve.data, direction === 'outbound' ? FULL_OUT : FULL_BACK, now) };
      },
    },
  };
}

interface Spend { requests: number; contenders: number; calls: number }
function stagedRegistry(spend: Spend): ProviderRegistry {
  const contenders: ContenderTrafficProvider = {
    id: 'google-routes',
    async getContenderCurves(_origin, batch: ContenderRequest[], context: ProviderContext) {
      spend.requests += 1;
      spend.contenders += batch.length;
      const now = context.horizonDays === 0 ? context.now : null;
      const provenance = { source: 'live' as const, observation: 'forecast' as const, confidence: 'high' as const, provider: 'google-routes', horizonDays: context.horizonDays };
      const curves = await Promise.all(
        batch.map(async ({ route }) => {
          const out = await model.getTravelCurve(route, 'outbound', context);
          const back = await model.getTravelCurve(route, 'return', context);
          if (out.status !== 'ok' || back.status !== 'ok') return null;
          const o = onGrid(out.data, OUT, now);
          const b = onGrid(back.data, BACK, now);
          spend.calls += o.samples.length + b.samples.length;
          return { outbound: ok(o, provenance), inbound: ok(b, provenance) };
        }),
      );
      return { granted: batch.length, curves, reason: null };
    },
  };
  return { ...createDemoRegistry(), traffic: new EstimateTrafficProvider(), contenders };
}

const TUNING: DateKey[] = ['2026-12-12', '2026-12-16', '2026-12-26', '2027-01-02', '2027-01-09', '2027-01-13', '2027-01-18', '2027-01-30', '2027-02-06', '2027-02-10', '2027-02-15', '2027-03-06'];
const HELD_OUT: DateKey[] = ['2026-12-05', '2026-12-19', '2026-12-31', '2027-01-06', '2027-01-23', '2027-01-27', '2027-02-03', '2027-02-13', '2027-02-20', '2027-02-24', '2027-03-13', '2027-03-20'];

interface Scenario { set: 'tuning' | 'held-out'; origin: Origin; date: DateKey; today: DateKey; now: MinuteOfDay; mode: 'today' | 'plan' }
function scenarios(): Scenario[] {
  const list: Scenario[] = [];
  for (const [set, days] of [['tuning', TUNING], ['held-out', HELD_OUT]] as const) {
    for (const origin of ORIGINS) {
      for (const date of days) {
        const nows = set === 'tuning' ? [at(5, 30), at(7, 0)] : [at(6, 0), at(8, 0)];
        for (const now of nows) list.push({ set, origin, date, today: date, now, mode: 'today' });
        list.push({ set, origin, date, today: addDays(date, -1), now: at(6, 0), mode: 'plan' });
      }
    }
  }
  return list;
}

/** Storm if any of the truth's top five drives on a road that isn't clear; else incident if any of them meets one. */
async function category(sc: Scenario, top: SkiDayPlan[]): Promise<'normal' | 'storm' | 'incident'> {
  const context = makeContext(sc.date, sc.today, sc.now);
  let storm = false;
  let incident = false;
  for (const plan of top) {
    for (const route of resolveAccessRoutes(plan.mountain, sc.origin)) {
      for (const direction of ['outbound', 'return'] as const) {
        const curve = await model.getTravelCurve(route, direction, context);
        if (curve.status !== 'ok') continue;
        if (curve.data.roadCondition && curve.data.roadCondition !== 'clear') storm = true;
        if (curve.data.incidents.length > 0) incident = true;
      }
    }
  }
  return storm ? 'storm' : incident ? 'incident' : 'normal';
}

const POLICIES: Record<string, ContenderPolicy> = {
  fixed3: FIXED_POLICY,
  adaptive: ADAPTIVE_POLICY,
  ...Object.fromEntries(
    JSON.parse(process.env.POWNOW_EVAL_GRID ?? '[]').map((p: { name: string; first: number; total: number; base: number; unknown: number; perHour?: number }) => [
      p.name,
      { firstRound: p.first, total: p.total, band: uncertaintyBand(p.base, p.unknown, p.perHour ?? 0) },
    ]),
  ),
};

describe.skipIf(!process.env.POWNOW_EVAL)('Track B evaluation', () => {
  it('measures regret for every policy, by day type, on tuning and held-out days', async () => {
    const truth = truthRegistry();
    const rows: Record<string, unknown>[] = [];
    const only = process.env.POWNOW_EVAL_ONLY;
    for (const sc of scenarios()) {
      if (only && only !== `${sc.origin.id}|${sc.date}|${sc.now}|${sc.mode}`) continue;
      const opts = { mountains: MOUNTAINS, origin: sc.origin, date: sc.date, today: sc.today, now: sc.now, liveContenders: 0 };
      const full = await recommend(truth, opts);
      if (full.noneConfirmedOpen) continue;
      if (only) {
        const est = await recommend(stagedRegistry({ requests: 0, contenders: 0, calls: 0 }), { ...opts, liveContenders: 0 });
        const line = (p: SkiDayPlan) => `${p.mountain.id.padEnd(15)} ${p.score.score} raw ${p.score.raw.toFixed(1)} ${p.travelBasis} ${p.departure ? `dep ${p.departure.departure} drive ${Math.round(p.departure.driveMinutes)} arr ${p.departure.arrival}` : p.timingIssue}`;
        console.log(`TRUTH\n${full.all.slice(0, 8).map(line).join('\n')}\nESTIMATE\n${est.all.slice(0, 10).map(line).join('\n')}`);
      }
      const callable = full.all.filter((plan) => plan.noCall === null && !plan.offSeasonMessage);
      const cat = await category(sc, callable.slice(0, 5));
      const row: Record<string, unknown> = {
        set: sc.set, origin: sc.origin.id, date: sc.date, now: sc.now, mode: sc.mode, category: cat,
        truthBest: full.best.mountain.id, truthScore: full.best.score.score, truthRaw: full.best.score.raw,
        runnerUpGap: callable[1] ? Math.round((full.best.score.raw - callable[1].score.raw) * 10) / 10 : null,
      };
      for (const [name, policy] of Object.entries(POLICIES)) {
        const spend: Spend = { requests: 0, contenders: 0, calls: 0 };
        const staged = await recommend(stagedRegistry(spend), { ...opts, liveContenders: undefined, contenderPolicy: policy });
        const onFull = full.all.find((plan) => plan.mountain.id === staged.best.mountain.id);
        const regret = onFull ? Math.max(0, full.best.score.score - onFull.score.score) : 10;
        const regretRaw = onFull ? Math.max(0, full.best.score.raw - onFull.score.raw) : 100;
        row[name] = { pick: staged.best.mountain.id, regret: Math.round(regret * 10) / 10, regretRaw: Math.round(regretRaw * 10) / 10, ...spend, truthInLive: staged.all.slice(0, staged.routing.live).some((p) => p.mountain.id === full.best.mountain.id) };
      }
      rows.push(row);
    }
    writeFileSync(process.env.POWNOW_EVAL!, JSON.stringify({ policies: Object.keys(POLICIES), rows }));
    if (!only) expect(rows.length).toBeGreaterThan(500);
  }, 3_600_000);
});
