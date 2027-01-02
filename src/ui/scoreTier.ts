import { cannotMakeIt, type ScoreTier, type SkiDayPlan, tierFor } from '@/domain/plan';

export { type ScoreTier, tierFor };

/** A plan's tier, or none: a day nobody can call, or this rider can't have, is never painted as a yes. */
export const planTier = (plan: SkiDayPlan): ScoreTier | null =>
  plan.offSeasonMessage || plan.noCall || cannotMakeIt(plan) ? null : tierFor(plan.score.score);
