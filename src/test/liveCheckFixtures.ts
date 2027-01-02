import type { Recommendation, RoadReport, SkiDayPlan } from '@/domain/plan';
import { buildPlan } from '@/engine/plan';
import { testInputs, testMountain } from '@/test/fixtures';

/** A plan timed on the route estimate, with this raw score and drive. */
export function estimated(id: string, raw: number, driveMinutes = 90, road: RoadReport['condition'] | null = null): SkiDayPlan {
  const plan = buildPlan(testInputs({ mountain: { ...testMountain(), id, shortName: id.toUpperCase() } }));
  return {
    ...plan,
    travelBasis: 'estimate',
    score: { ...plan.score, raw },
    departure: plan.departure ? { ...plan.departure, driveMinutes } : null,
    roadReport: road
      ? { agency: 'CDOT', text: 'x', condition: road, updatedAt: '2026-01-17T12:00:00Z', scope: null, checkedAt: null, sourceUrl: null, sourceName: null }
      : null,
  };
}

export function ranked(plans: SkiDayPlan[]): Recommendation {
  return {
    date: '2026-01-17',
    origin: plans[0]!.origin,
    best: plans[0]!,
    alternatives: plans.slice(1),
    all: plans,
    comparison: '',
    others: [],
    stayHome: null,
    generatedAt: '2026-01-17T12:00:00Z',
    usingDemoData: false,
    caveats: [],
    noneOpen: false,
    noneConfirmedOpen: false,
    cannotMake: null,
    noCallCause: null,
    nextOpening: null,
  } as Recommendation;
}
