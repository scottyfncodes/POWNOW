import type { ReturnOption, SkiDayPlan } from '@/domain/plan';
import { formatClock, formatDelta, formatDuration, type MinuteOfDay } from '@/domain/time';
import { stayOrGo, stayOrGoLadder } from '@/engine/plan';
import { TRAFFIC_GLYPH, TRAFFIC_WORD } from './chart';
import { TravelCurveChart } from './TravelCurveChart';
import { GoogleMapsAttribution, usesGoogleRouting } from '@/ui/components/GoogleMapsAttribution';
import { isEstimatedDrive } from '@/ui/components/DriveSource';
import { windowLabel } from './DayWindows';
import { HighwayLines } from './HighwayLines';

export interface ReturnPlannerProps {
  plan: SkiDayPlan;
  /** Present only for today: enables the live stay-or-go call. */
  now?: MinuteOfDay | null;
}

/**
 * The half of the ski day everyone forgets until they are sitting in it.
 *
 * A navigation app tells you how long the drive is. This tells you whether to
 * get in the car at all — including the cases where the right answer is to
 * stay, ski another lap, and let the road empty out.
 */
export function ReturnPlanner({ plan, now }: ReturnPlannerProps) {
  const recommended = plan.return;
  if (!recommended || plan.returnOptions.length < 2) return null;

  const ladder = stayOrGoLadder(plan);
  // The live call only makes sense while the day is actually happening.
  const withinDay =
    now != null && plan.isToday && now >= plan.snowClock.open && now <= plan.snowClock.close + 150;
  const advice = withinDay ? stayOrGo(plan, now) : null;

  return (
    <section className="panel" aria-labelledby="return-heading">
      <header className="panel-head">
        <h2 id="return-heading" className="section-title">
          When to head home
        </h2>
        <p className="panel-head-note">
          Best window <strong>{plan.homeWindow ? windowLabel(plan.homeWindow) : formatClock(recommended.departure)}</strong>
        </p>
      </header>

      <p className="return-lead">{leadFor(plan)}</p>

      {advice && (
        <div className={`stayorgo is-${advice.verdict}`} role="status">
          <p className="stayorgo-when">If you're up there now</p>
          <p className="stayorgo-head">{advice.headline}</p>
          <p className="stayorgo-detail">{advice.detail}</p>
          {advice.basis === 'estimate' && <p className="stayorgo-basis"><span className="srctag is-lead">Estimate</span>From the usual pattern, not live traffic.</p>}
          {advice.leaveNow && advice.leaveLater && (
            <p className="stayorgo-compare">
              Leave now, home around {formatClock(advice.leaveNow.homeArrival)}. Leave{' '}
              {formatClock(advice.leaveLater.departure)}, home around{' '}
              {formatClock(advice.leaveLater.homeArrival)}.
            </p>
          )}
        </div>
      )}

      <HighwayLines read={plan.highway?.return} />

      <TravelCurveChart
        points={plan.returnOptions.map((option) => ({
          departure: option.departure,
          driveMinutes: option.driveMinutes,
        }))}
        markedMinute={recommended.departure}
        label={`Drive home to ${plan.origin.shortName} by the time you leave the mountain`}
      />

      <div className="ladder-scroll scroll-x" role="region" aria-label="Stay or go, time by time" tabIndex={0}>
      <table className="ladder">
        <caption className="visually-hidden">Stay or go: leaving later versus the sweet spot</caption>
        <thead>
          <tr>
            <th scope="col">Leave</th>
            <th scope="col">Home</th>
            <th scope="col">+Mountain</th>
            <th scope="col">+Drive</th>
            <th scope="col">{isEstimatedDrive(plan) ? 'Typical traffic' : 'Traffic'}</th>
          </tr>
        </thead>
        <tbody>
          {ladder.map((option) => (
            <tr key={option.departure} className={option.recommended ? 'is-recommended' : ''}>
              <th scope="row" className="numeral">
                {formatClock(option.departure)}
                {option.recommended && <span className="ladder-flag">best</span>}
              </th>
              <td className="numeral">{formatClock(option.homeArrival)}</td>
              <td className="numeral">
                {option.extraMountainMinutes === 0 ? '–' : formatDelta(option.extraMountainMinutes)}
              </td>
              <td className="numeral">
                {option.extraDriveMinutes === 0 ? '–' : formatDelta(option.extraDriveMinutes)}
              </td>
              <td>
                <span className={`traffic is-${option.trafficLight}`}>
                  <span aria-hidden="true">{TRAFFIC_GLYPH[option.trafficLight]}</span>{' '}
                  {TRAFFIC_WORD[option.trafficLight]}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      <p className="ladder-verdict">{returnVerdict(recommended, ladder)}</p>
      {usesGoogleRouting(plan) && <GoogleMapsAttribution />}
    </section>
  );
}

/**
 * The return decision stated up front. Without this the panel opened on a
 * chart and a table and left the reader to work out what it was arguing — for
 * the half of the ski day most people never think about until they are sitting
 * in it, that is the wrong way round.
 */
function leadFor(plan: SkiDayPlan): string {
  const recommended = plan.return;
  if (!recommended) return '';
  const slowest = plan.returnOptions.reduce((top, option) => (option.driveMinutes > top.driveMinutes ? option : top));
  const quickest = plan.returnOptions.reduce((low, option) => (option.driveMinutes < low.driveMinutes ? option : low));
  const cost = slowest.driveMinutes - recommended.driveMinutes;
  const saving = recommended.driveMinutes - quickest.driveMinutes;
  const lead = `Leave at ${formatClock(recommended.departure)} and you're home around ${formatClock(recommended.homeArrival)}.`;

  if (cost > 12) {
    return `${lead} Leave in the thick of the usual rush, around ${formatClock(slowest.departure)}, and the same drive runs about ${formatDuration(cost)} longer.`;
  }
  if (saving > 12) {
    return `${lead} That is inside the usual rush, traded for the skiing: at ${formatClock(quickest.departure)} the same drive runs about ${formatDuration(saving)} shorter.`;
  }
  return `${lead} The drive usually changes little through the afternoon, so let the skiing decide.`;
}

function returnVerdict(recommended: ReturnOption, ladder: ReturnOption[]): string {
  const worst = ladder.reduce((top, option) => (option.extraDriveMinutes > top.extraDriveMinutes ? option : top));
  if (worst.extraDriveMinutes <= 10) {
    return `No other time here usually costs you much more driving. Ski until you're done: ${formatClock(recommended.departure)} is when the day stops paying you back.`;
  }
  return `Leave at ${formatClock(recommended.departure)} and you get most of the good skiing without getting swallowed by the afternoon. Leave at ${formatClock(worst.departure)} and the same drive usually costs you ${formatDuration(worst.extraDriveMinutes)} more.`;
}
