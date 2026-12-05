import type { RoadCondition } from '@/domain/conditions';
import type { Recommendation, SkiDayPlan } from '@/domain/plan';
import { isNotSkiable } from './plan';

/**
 * Which mountains a rider's "Check live traffic" asks about.
 *
 * Rankings are timed on the route estimate. Live traffic could only change
 * the answer between mountains whose scores are close enough for an
 * estimate's error to matter, so the check asks about the pick and the
 * mountains whose uncertainty band reaches it, and no others: at most
 * LIVE_CHECK_CONTENDERS, one Google call each, only when the rider asks.
 *
 * The band was chosen on simulated days by an evaluation on a branch that
 * was never merged (Track B); it is not real-world validated: a base, plus what the road
 * report says about how far live traffic may move an estimated drive, plus a
 * share for every hour of driving, since an estimate's error grows with the
 * length of the drive. Scores are in raw points (0..100).
 */
export const LIVE_CHECK_CONTENDERS = 3;

const BAND_BASE = 2;
const BAND_PER_HOUR = 2;
/** No road report at all: as uncertain as a wet road, and a little more. */
const BAND_UNKNOWN_ROAD = 3;
const ROAD_BAND: Record<RoadCondition, number> = { clear: 0, wet: 2, 'snow-packed': 5, 'chains-required': 8, closed: 8 };

export function uncertaintyBand(plan: SkiDayPlan): number {
  const road = plan.roadReport ? ROAD_BAND[plan.roadReport.condition] : BAND_UNKNOWN_ROAD;
  const hours = plan.departure ? plan.departure.driveMinutes / 60 : 0;
  return BAND_BASE + road + BAND_PER_HOUR * hours;
}

/** A plan a live check can say something useful about: today, skiable, callable, timed on the estimate. */
function checkable(plan: SkiDayPlan): boolean {
  return (
    plan.isToday &&
    !isNotSkiable(plan) &&
    plan.noCall === null &&
    plan.offSeasonMessage === null &&
    plan.travelBasis === 'estimate' &&
    plan.departure !== null &&
    plan.routeEnds !== null
  );
}

/** The pick first, then the closest rivals whose band reaches it. Empty when the pick itself can't be checked. */
export function liveCheckContenders(recommendation: Recommendation, max = LIVE_CHECK_CONTENDERS): SkiDayPlan[] {
  const leader = recommendation.best;
  if (recommendation.noneConfirmedOpen || !checkable(leader)) return [];
  const floor = leader.score.raw - uncertaintyBand(leader);
  const rivals = recommendation.alternatives.filter((plan) => checkable(plan) && plan.score.raw + uncertaintyBand(plan) >= floor);
  return [leader, ...rivals].slice(0, Math.max(1, max));
}
