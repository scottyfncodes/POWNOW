import type { SkiDayPlan } from '@/domain/plan';

/** A drive the app estimated itself, rather than one a traffic source timed. */
export const isEstimatedDrive = (plan: SkiDayPlan): boolean => plan.travelBasis === 'estimate' && plan.departure !== null;

/** What an estimated drive rests on, said in full where there is room. */
export const ESTIMATE_NOTE = 'Estimated from the route, typical ski traffic and any road report. Not live traffic.';
/** The same, after an "Estimate" tag. */
export const ESTIMATE_DETAIL = 'From the route, typical ski traffic and any road report. Not live traffic.';

/** Set quietly after an estimated drive time, like the other source tags. */
export function EstimateTag() {
  return (
    <span className="srctag" title={ESTIMATE_NOTE}>
      Estimate
    </span>
  );
}
