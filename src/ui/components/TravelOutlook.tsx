import type { SkiDayPlan } from '@/domain/plan';
import type { DayRisk } from '@/domain/risk';
import { EVIDENCE_LABEL, type LegOutlook, OUTLOOK_LABEL, type OutlookSignal, outlookTitle } from '@/domain/outlook';
import { cannotMakeIt } from '@/domain/plan';
import { formatClock, type MinuteOfDay } from '@/domain/time';
import { relativeTime } from './DataSources';

/** The drive in one line under the pick: how it looks, the one reason, and what that rests on. */
export function OutlookLine({ plan }: { plan: SkiDayPlan }) {
  if (cannotMakeIt(plan)) return null;
  const { outlook } = plan;
  return (
    <span className={`outlookline is-${outlook.state}`}>
      <span className="outlookline-key">Drive</span>{' '}
      <span className="outlookline-state">{outlookTitle(outlook)}.</span> {outlook.because.text}
      {outlook.state !== 'unknown' && <span className="srctag">{EVIDENCE_LABEL[outlook.because.kind]}</span>}
    </span>
  );
}

/** The risks the outlook line above them hasn't already said. */
export const risksBesideOutlook = ({ outlook, score }: SkiDayPlan): DayRisk[] =>
  score.risks.filter((risk) => {
    if (risk.key === 'travel') return false;
    if (risk.key === 'roads') return outlook.because.about !== 'roads';
    return !(risk.key === 'alert' && outlook.because.about === 'alert' && outlook.because.text.startsWith(risk.title));
  });

/**
 * Both directions of the drive and everything that was looked at, each line
 * tagged with what it rests on. Never says a road is safe, open or clear.
 */
export function TravelOutlookPanel({ plan }: { plan: SkiDayPlan }) {
  if (plan.offSeasonMessage || cannotMakeIt(plan)) return null;
  const { outbound, return: home } = plan.outlook;
  return (
    <section className="panel" aria-labelledby="outlook-heading">
      <header className="panel-head">
        <h2 id="outlook-heading" className="section-title">
          The round trip
        </h2>
        <p className="panel-head-note">Delay and conditions, not a safety call</p>
      </header>
      <div className="outlooklegs">
        <Leg name="Up" at={plan.departure?.departure ?? null} leg={outbound} />
        <Leg name="Home" at={plan.return?.departure ?? null} leg={home} />
      </div>
    </section>
  );
}

function Leg({ name, at, leg }: { name: string; at: MinuteOfDay | null; leg: LegOutlook }) {
  return (
    <div className={`outlookleg is-${leg.state}`}>
      <h3 className="outlookleg-head">
        <span className="outlookleg-when">
          {name}
          {at !== null && <span className="numeral">, leaving {formatClock(at)}</span>}
        </span>
        <span className="outlookleg-state">{OUTLOOK_LABEL[leg.state]}</span>
      </h3>
      <ul className="outlookleg-signals">
        {leg.signals.map((signal) => (
          <li key={`${signal.about}-${signal.text}`}>
            {signal.text}
            <span className="outlookleg-source">
              <span className="srctag is-lead">{EVIDENCE_LABEL[signal.kind]}</span>
              {signalSource(signal)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function signalSource({ about, kind, source, asOf }: OutlookSignal): string {
  if (kind === 'unavailable') return '';
  if (kind === 'typical') return `${source}, not live`;
  if (!asOf) return source;
  return `${source}, ${kind === 'forecast' ? 'updated' : about === 'roads' ? 'reported' : 'checked'} ${relativeTime(asOf)}`;
}
