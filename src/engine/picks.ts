import { WORTH_THE_DRIVE } from '@/config/weights';
import { type OutlookState, outlookTitle, type TravelOutlook } from '@/domain/outlook';
import { cannotMakeIt, type OtherPick, type Recommendation, type SkiDayPlan, tierFor } from '@/domain/plan';
import { formatDuration, lerp, type Minutes } from '@/domain/time';

/**
 * What sits either side of the pick: the day with better snow, and the day that asks less. And the answer no
 * other ski app gives, which is not to go.
 */

/** Less than this apart and two drives are the same drive. */
const LESS_DRIVING: Minutes = 20;
/** An inch, or this many points of snow score, before one mountain's snow is called better than another's. */
const MORE_SNOW_IN = 1;
const MORE_SNOW_POINTS = 8;
/** Further than this past the pick, better snow is another trip, not a swap. */
const MOST_EXTRA_DRIVING: Minutes = 90;
/** A day shorter than this is easy and not worth the gas. */
const LEAST_SKIING: Minutes = 150;
/** What a rough road costs the day, in minutes of driving, when two days are compared for ease. */
const ROAD_EFFORT: Record<OutlookState, Minutes> = { favorable: 0, unknown: 5, elevated: 10, high: 25, avoid: 120 };

/** The same states in order, for saying which of two drives is the rougher. */
const ROUGHER: Record<OutlookState, number> = { favorable: 0, unknown: 1, elevated: 2, high: 3, avoid: 4 };

interface RoundTrip {
  driving: Minutes;
  skiing: Minutes;
  effort: Minutes;
}

function roundTrip(plan: SkiDayPlan): RoundTrip | null {
  if (!plan.departure || !plan.return) return null;
  const driving = plan.departure.driveMinutes + plan.return.driveMinutes;
  return { driving, skiing: plan.return.mountainMinutes, effort: driving + ROAD_EFFORT[plan.outlook.outbound.state] + ROAD_EFFORT[plan.outlook.return.state] };
}

const snowPoints = (plan: SkiDayPlan): number | null => {
  const factor = plan.score.factors.find((candidate) => candidate.key === 'snow');
  return factor && !factor.imputed ? factor.value : null;
};

/** Why this much skiing does not justify this much driving, however good the snow, or null. */
export function tooMuchRoad(skiing: Minutes, driving: Minutes, sleepVsSend: number): string | null {
  const { shortDayMinutes, fullDayMinutes, shortDayRatio, fullDayRatio } = WORTH_THE_DRIVE;
  const full = lerp(fullDayRatio.sleep, fullDayRatio.send, sleepVsSend);
  const ratio = lerp(shortDayRatio, full, (skiing - shortDayMinutes) / (fullDayMinutes - shortDayMinutes));
  return driving > skiing * ratio ? `${formatDuration(driving)} of driving for ${formatDuration(skiing)} on snow.` : null;
}

/** Why the drive rules a day out on its own, whatever the mountain scores, or null. */
export function driveNotWorthIt(up: SkiDayPlan['departure'], home: SkiDayPlan['return'], outlook: TravelOutlook, sleepVsSend: number): string | null {
  if (!up || !home) return null;
  if (outlook.state === 'avoid') return outlook.because.text;
  return tooMuchRoad(home.mountainMinutes, up.driveMinutes + home.driveMinutes, sleepVsSend);
}

const worthGoing = (plan: SkiDayPlan): boolean => plan.departure !== null && plan.notWorthIt === null && tierFor(plan.score.score) !== 'skip';

/**
 * The other days worth weighing against the pick, each with what it trades: time on snow, time driving and the
 * road. Only a real difference makes one, so there are often none.
 */
export function otherPicks(best: SkiDayPlan, callable: readonly SkiDayPlan[]): OtherPick[] {
  const mine = roundTrip(best);
  if (!mine) return [];
  const rivals = callable.filter((plan) => plan !== best && worthGoing(plan));

  const mySnow = snowPoints(best);
  const snow =
    mySnow === null
      ? undefined
      : rivals
          .filter((plan) => plan.snowState !== 'none' && plan.snowState !== 'unavailable' && roundTrip(plan)!.driving - mine.driving <= MOST_EXTRA_DRIVING)
          .filter((plan) => (plan.freshSnowIn ?? 0) - (best.freshSnowIn ?? 0) >= MORE_SNOW_IN || (snowPoints(plan) ?? 0) - mySnow >= MORE_SNOW_POINTS)
          .sort((a, b) => (snowPoints(b) ?? 0) - (snowPoints(a) ?? 0) || b.score.raw - a.score.raw)[0];

  const easiest = rivals
    .filter((plan) => {
      const theirs = roundTrip(plan)!;
      return theirs.skiing >= LEAST_SKIING && mine.driving - theirs.driving >= LESS_DRIVING && ROUGHER[plan.outlook.state] <= ROUGHER[best.outlook.state];
    })
    .sort((a, b) => roundTrip(a)!.effort - roundTrip(b)!.effort)[0];

  const pick = (plan: SkiDayPlan, kinds: OtherPick['kinds']): OtherPick => {
    const theirs = roundTrip(plan)!;
    return { plan, kinds, skiing: theirs.skiing, driving: theirs.driving, moreSkiing: theirs.skiing - mine.skiing, moreDriving: theirs.driving - mine.driving };
  };
  if (snow && snow === easiest) return [pick(snow, ['snow', 'easiest'])];
  return [...(snow ? [pick(snow, ['snow'])] : []), ...(easiest ? [pick(easiest, ['easiest'])] : [])];
}

/**
 * Why the honest answer is to stay home, or null when some day out there is worth the drive. It is about the whole
 * field: one poor mountain is a ranking, all of them is an answer.
 */
export function stayHomeReason(best: SkiDayPlan, callable: readonly SkiDayPlan[]): Recommendation['stayHome'] {
  const trip = roundTrip(best);
  if (!trip || cannotMakeIt(best) || callable.some(worthGoing)) return null;
  if (best.outlook.state === 'avoid') return `${best.outlook.because.text} No other mountain in reach is worth the trip.`;
  return `The best in reach is ${best.mountain.name} at ${best.score.score.toFixed(1)} out of 10: ${formatDuration(trip.driving)} of driving for ${formatDuration(trip.skiing)} on snow.`;
}

const against = (minutes: Minutes, what: string): string | null =>
  Math.abs(minutes) < 10 ? null : `${formatDuration(Math.abs(minutes))} ${minutes > 0 ? 'more' : 'less'} ${what}`;

/** What choosing this day over the pick trades, in numbers: the snow, the time each way, and the road. */
export function tradeWords({ plan, kinds, moreDriving, moreSkiing }: OtherPick, best: SkiDayPlan): string {
  const theirs = plan.freshSnowIn ?? 0;
  const mine = best.freshSnowIn ?? 0;
  const snow = !kinds.includes('snow')
    ? null
    : theirs - mine >= MORE_SNOW_IN
      ? `${theirs.toFixed(theirs < 10 ? 1 : 0)}" overnight against ${mine.toFixed(mine < 10 ? 1 : 0)}"`
      : `Snow scores ${Math.round(snowPoints(plan) ?? 0)} of 100 against ${Math.round(snowPoints(best) ?? 0)}`;
  const time = [against(moreDriving, 'driving'), against(moreSkiing, 'on snow')].filter((part) => part !== null).join(', ');
  const rougher = ROUGHER[plan.outlook.state] - ROUGHER[best.outlook.state];
  const road = rougher > 0 ? outlookTitle(plan.outlook) : rougher < 0 && plan.outlook.state !== 'unknown' ? 'Less risk on the road' : null;
  const words = [snow, time || 'About the same time driving and on snow', road].filter((part) => part !== null);
  return `${words.join('. ')}.`;
}
