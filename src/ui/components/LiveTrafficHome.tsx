import { useState } from 'react';
import type { GeoPoint } from '@/domain/mountain';
import { formatClock, formatDuration, type MinuteOfDay } from '@/domain/time';
import { checkTrafficHome, type HomeCheckResult } from '@/providers/live/liveTrafficCheck';
import { GoogleMapsAttribution } from './GoogleMapsAttribution';

type State = { phase: 'idle' } | { phase: 'checking' } | { phase: 'done'; result: HomeCheckResult };

/**
 * "Check live traffic home": Google is asked once, on tap, about leaving now
 * and at most two later times. Now is live; later is Google's prediction and
 * says so. The answer sits here until the page moves on and is kept nowhere.
 */
export function LiveTrafficHome({ apiBaseUrl, mountain, home, later }: { apiBaseUrl: string; mountain: GeoPoint; home: GeoPoint; later: readonly MinuteOfDay[] }) {
  const [state, setState] = useState<State>({ phase: 'idle' });

  const run = async () => {
    setState({ phase: 'checking' });
    setState({ phase: 'done', result: await checkTrafficHome(apiBaseUrl, mountain, home, later) });
  };

  if (state.phase !== 'done') {
    return (
      <div className="livecheck">
        <button type="button" className="livecheck-button" onClick={run} disabled={state.phase === 'checking'}>
          {state.phase === 'checking' ? 'Checking live traffic…' : 'Check live traffic home'}
        </button>
        <p className="livecheck-hint">Asks Google about leaving now{later.length > 0 && `, and its prediction for ${later.map((minute) => formatClock(minute)).join(' and ')}`}.</p>
      </div>
    );
  }

  const { result } = state;
  if (result.status === 'unavailable') {
    return (
      <div className="livecheck" role="status">
        <p className="livecheck-hint">{result.reason} The times above are estimates.</p>
      </div>
    );
  }
  const checked = new Date(result.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return (
    <section className="livecheck is-done" aria-label="Live traffic home" role="status">
      <p className="livecheck-head">
        <span>Google's drive home</span>
        <span className="livecheck-when">checked {checked}</span>
      </p>
      <ul className="livecheck-rows">
        {result.drives.map(({ minute, durationMinutes }) => (
          <li key={minute ?? 'now'}>
            <span className="livecheck-name">{minute === null ? 'Leaving now' : `Leaving ${formatClock(minute)}`}</span>
            <span className="livecheck-times numeral">
              <span className="livecheck-live">{formatDuration(durationMinutes)}</span>
              <span className="livecheck-detail">{minute === null ? 'Live traffic' : 'Google prediction'}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="livecheck-foot">Not saved. The answer above still rests on its own sources.</p>
      <GoogleMapsAttribution className="livecheck-gmaps" />
    </section>
  );
}
