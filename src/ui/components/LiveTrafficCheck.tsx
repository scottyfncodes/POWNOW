import { useState } from 'react';
import type { Recommendation, SkiDayPlan } from '@/domain/plan';
import { formatClock, formatDelta, formatDuration } from '@/domain/time';
import { liveCheckContenders } from '@/engine/liveCheck';
import { checkLiveTraffic, type LiveCheckResult } from '@/providers/live/liveTrafficCheck';
import { GoogleMapsAttribution } from './GoogleMapsAttribution';

/**
 * "Check live traffic", under the winner of today's ranking. Nothing is asked of Google until
 * the rider taps; then one request times the pick and the close rivals whose
 * estimates could plausibly swap places (`engine/liveCheck.ts`). The answer
 * sits beside the estimates and changes nothing: the ranking stays on
 * estimates, and the live times are dropped when the page moves on.
 */
export const LIVE_CHECK_FOOTNOTE = "Google's traffic for the times shown, not saved. Rankings still use estimates.";

type State = { phase: 'idle' } | { phase: 'checking' } | { phase: 'done'; result: LiveCheckResult };

export function LiveTrafficCheck({ recommendation, apiBaseUrl }: { recommendation: Recommendation; apiBaseUrl: string }) {
  const [state, setState] = useState<State>({ phase: 'idle' });
  const contenders = liveCheckContenders(recommendation);
  if (contenders.length === 0) return null;

  const run = async () => {
    setState({ phase: 'checking' });
    setState({ phase: 'done', result: await checkLiveTraffic(apiBaseUrl, contenders) });
  };

  if (state.phase !== 'done') {
    return (
      <div className="livecheck">
        <button type="button" className="livecheck-button" onClick={run} disabled={state.phase === 'checking'}>
          {state.phase === 'checking' ? 'Checking live traffic…' : 'Check live traffic'}
        </button>
        <p className="livecheck-hint">
          Times the drive to {names(contenders)} with live traffic. Rankings stay on estimates.
        </p>
      </div>
    );
  }

  const { result } = state;
  if (result.status === 'unavailable') {
    return (
      <div className="livecheck" role="status">
        <p className="livecheck-hint">{result.reason} These are estimates.</p>
      </div>
    );
  }

  const checked = new Date(result.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return (
    <section className="livecheck is-done" aria-label="Live traffic" role="status">
      <p className="livecheck-head">
        <span>Live traffic</span>
        <span className="livecheck-when">checked {checked}</span>
      </p>
      <ul className="livecheck-rows">
        {contenders.map((plan) => {
          const drive = result.drives.find((candidate) => candidate.mountainId === plan.mountain.id);
          const estimate = plan.departure!.driveMinutes;
          // Compared with the estimate only when Google timed the same departure.
          const comparable = drive?.departure != null;
          return (
            <li key={plan.mountain.id}>
              <span className="livecheck-name">{plan.mountain.shortName}</span>
              <span className="livecheck-times numeral">
                {drive ? (
                  <>
                    <span className="livecheck-live">{formatDuration(drive.durationMinutes)}</span>
                    {comparable && drive.durationMinutes !== estimate && (
                      <span className="livecheck-delta"> {formatDelta(drive.durationMinutes - estimate)}</span>
                    )}
                    <span className="livecheck-detail">
                      {comparable ? `leaving ${formatClock(plan.departure!.departure)} · estimate ${formatDuration(estimate)}` : 'leaving now'}
                    </span>
                  </>
                ) : (
                  <span className="livecheck-detail">No live time for this drive</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="livecheck-foot">{LIVE_CHECK_FOOTNOTE}</p>
      <GoogleMapsAttribution className="livecheck-gmaps" />
    </section>
  );
}

function names(plans: SkiDayPlan[]): string {
  const all = plans.map((plan) => plan.mountain.shortName);
  if (all.length === 1) return all[0]!;
  return `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
}
