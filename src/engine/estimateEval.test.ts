import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS } from '@/data/origins';
import type { TravelCurve } from '@/domain/conditions';
import { addDays, type DateKey } from '@/domain/dates';
import type { Origin } from '@/domain/mountain';
import type { SkiDayPlan } from '@/domain/plan';
import { unavailable } from '@/domain/provenance';
import { at, type MinuteOfDay } from '@/domain/time';
import { createRng, hashSeed } from '@/lib/random';
import { createDemoRegistry } from '@/providers/demo';
import { DemoTrafficProvider } from '@/providers/demo/traffic';
import { EstimateTrafficProvider } from '@/providers/live/estimateTraffic';
import type { ProviderRegistry } from '@/providers/types';
import { makeContext } from './inputs';
import { recommend } from './plan';
import { resolveAccessRoutes } from './routing';

/**
 * Estimate-first accuracy: the default ranking (every drive on the route estimate) against a full-curve
 * reference, by regret: how many points worse the estimate's pick scores, on the reference's own curves,
 * than the reference's winner. By day type, on tuning and held-out days.
 *
 * The reference is the demo traffic model (storms, road state, incidents, demand) on the full 9 + 11
 * departure grid. It shares structure with the estimate, so POWNOW_EVAL_NOISE = sigma adds real-world
 * error the estimate cannot know (a per-route, per-day log-normal deviation that drifts across the day).
 * Run with POWNOW_EVAL=<out.json>; skipped otherwise.
 */
const FULL = { outbound: [240, 270, 300, 330, 360, 390, 420, 450, 480], return: [630, 660, 690, 780, 810, 840, 870, 900, 960, 1020, 1080] };
const NOISE = Number(process.env.POWNOW_EVAL_NOISE ?? 0);
const demo = new DemoTrafficProvider();

async function truthCurve(...args: Parameters<DemoTrafficProvider['getTravelCurve']>) {
  const [route, direction, context] = args;
  const curve = await demo.getTravelCurve(route, direction, context);
  if (curve.status !== 'ok') return curve;
  const rng = createRng(hashSeed('eval-noise', context.date, route.id, direction));
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rng.next())) * Math.cos(2 * Math.PI * rng.next());
  const level = gauss();
  const drift = gauss();
  const now = context.horizonDays === 0 ? context.now : null;
  const grid = FULL[direction];
  const ahead = now === null ? grid : grid.filter((minute) => minute > now + 2);
  const points = ahead.length < grid.length && now !== null ? [now, ...ahead] : ahead;
  const near = (minute: number) => curve.data.samples.reduce((best, s) => (Math.abs(s.departure - minute) < Math.abs(best.departure - minute) ? s : best));
  const samples = points.map((minute) => {
    const factor = NOISE === 0 ? 1 : Math.exp(NOISE * (level + 0.5 * drift * ((minute - 240) / 600)));
    const sample = near(minute);
    return { ...sample, departure: minute, durationMinutes: Math.max(1, Math.round(sample.durationMinutes * factor)) };
  });
  return { ...curve, data: { ...curve.data, samples } satisfies TravelCurve };
}

const truth = (): ProviderRegistry => ({ ...createDemoRegistry(), traffic: { id: 'full-grid', getTravelCurve: truthCurve } });
/** POWNOW_EVAL_BASELINE=none ranks with no drive data at all: production while live traffic is paused. */
const estimateFirst = (): ProviderRegistry =>
  process.env.POWNOW_EVAL_BASELINE === 'none'
    ? { ...createDemoRegistry(), traffic: { id: 'traffic-paused', getTravelCurve: async () => unavailable('traffic-paused', 'Live traffic is paused.') } }
    : { ...createDemoRegistry(), traffic: new EstimateTrafficProvider() };

const TUNING: DateKey[] = ['2026-12-12', '2026-12-16', '2026-12-26', '2027-01-02', '2027-01-09', '2027-01-13', '2027-01-18', '2027-01-30', '2027-02-06', '2027-02-10', '2027-02-15', '2027-03-06'];
const HELD_OUT: DateKey[] = ['2026-12-05', '2026-12-19', '2026-12-31', '2027-01-06', '2027-01-23', '2027-01-27', '2027-02-03', '2027-02-13', '2027-02-20', '2027-02-24', '2027-03-13', '2027-03-20'];

interface Scenario { set: string; origin: Origin; date: DateKey; today: DateKey; now: MinuteOfDay; mode: string }
function scenarios(): Scenario[] {
  const list: Scenario[] = [];
  for (const [set, days] of [['tuning', TUNING], ['held-out', HELD_OUT]] as const) {
    for (const origin of ORIGINS) {
      for (const date of days) {
        for (const now of set === 'tuning' ? [at(5, 30), at(7, 0)] : [at(6, 0), at(8, 0)]) list.push({ set, origin, date, today: date, now, mode: 'today' });
        list.push({ set, origin, date, today: addDays(date, -1), now: at(6, 0), mode: 'plan' });
      }
    }
  }
  return list;
}

async function category(sc: Scenario, top: SkiDayPlan[]) {
  const context = makeContext(sc.date, sc.today, sc.now);
  let storm = false;
  let incident = false;
  for (const plan of top) {
    for (const route of resolveAccessRoutes(plan.mountain, sc.origin)) {
      for (const direction of ['outbound', 'return'] as const) {
        const curve = await demo.getTravelCurve(route, direction, context);
        if (curve.status !== 'ok') continue;
        if (curve.data.roadCondition && curve.data.roadCondition !== 'clear') storm = true;
        if (curve.data.incidents.length > 0) incident = true;
      }
    }
  }
  return storm ? 'storm' : incident ? 'incident' : 'normal';
}

describe.skipIf(!process.env.POWNOW_EVAL)('estimate-first accuracy', () => {
  it('measures regret against full-curve rankings', async () => {
    const rows = [];
    for (const sc of scenarios()) {
      const options = { mountains: MOUNTAINS, origin: sc.origin, date: sc.date, today: sc.today, now: sc.now };
      const full = await recommend(truth(), options);
      if (full.noneConfirmedOpen) continue;
      const picked = await recommend(estimateFirst(), options);
      const onFull = full.all.find((plan) => plan.mountain.id === picked.best.mountain.id);
      const regret = onFull ? Math.max(0, Math.round((full.best.score.score - onFull.score.score) * 10) / 10) : 10;
      const callable = full.all.filter((plan) => plan.noCall === null && !plan.offSeasonMessage);
      rows.push({ set: sc.set, origin: sc.origin.id, date: sc.date, now: sc.now, mode: sc.mode, category: await category(sc, callable.slice(0, 5)), truth: full.best.mountain.id, pick: picked.best.mountain.id, regret });
    }
    writeFileSync(process.env.POWNOW_EVAL!, JSON.stringify(rows));
    expect(rows.length).toBeGreaterThan(500);
  }, 3_600_000);
});
