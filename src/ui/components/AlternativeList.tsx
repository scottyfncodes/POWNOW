import { openSummary } from '@/domain/conditions';
import { forwardRef } from 'react';
import type { SkiDayPlan } from '@/domain/plan';
import { formatPrice } from '@/domain/pricing';
import { formatClock, formatDuration } from '@/domain/time';
import { planTier } from '@/ui/scoreTier';
import { shortTimingLabel } from './timingLabel';
import { GoogleMapsAttribution, usesGoogleRouting } from '@/ui/components/GoogleMapsAttribution';
import { isEstimatedDrive } from '@/ui/components/DriveSource';

export interface AlternativeListProps {
  alternatives: SkiDayPlan[];
  comparison: string;
  /** How many mountains are in the ranking these came from. */
  rankedCount: number;
  onSelect: (mountainId: string) => void;
  onSeeAll: () => void;
}

/**
 * Alternatives are shown as *trade-offs*, never as a table of metrics to
 * compare by hand. Each chip says which way it cuts, so the list can be
 * scanned rather than read — the point is to make the winner's win legible,
 * not to hand the user a spreadsheet and wish them luck.
 */
export const AlternativeList = forwardRef<HTMLElement, AlternativeListProps>(
  function AlternativeList({ alternatives, comparison, rankedCount, onSelect, onSeeAll }, ref) {
    if (alternatives.length === 0) return null;

    return (
      <section className="panel" aria-labelledby="alts-heading" ref={ref} tabIndex={-1}>
        <header className="panel-head">
          <h2 id="alts-heading" className="section-title">
            The alternatives
          </h2>
        </header>
        <p className="alts-comparison">{comparison}</p>

        <ul className="alts">
          {alternatives.map((plan) => (
            <li key={plan.mountain.id}>
              <button
                type="button"
                className="alt"
                onClick={() => onSelect(plan.mountain.id)}
              >
                <span className="alt-head">
                  <span className="alt-names">
                    <span className="alt-name">{plan.mountain.shortName}</span>
                    {plan.mountain.name.toUpperCase() !== plan.mountain.shortName.toUpperCase() && (
                      <span className="alt-fullname">{plan.mountain.name}</span>
                    )}
                  </span>
                  <span className={`alt-score numeral${planTier(plan) ? ` is-${planTier(plan)}` : ''}`}>
                    {planTier(plan) ? plan.score.score.toFixed(1) : '–'}
                  </span>
                </span>
                <span className="alt-meta">
                  {plan.departure && plan.return ? (
                    <>
                      Leave {formatClock(plan.departure.departure)} ·{' '}
                      {formatDuration(plan.departure.driveMinutes)}
                      {isEstimatedDrive(plan) ? ' up (estimate) · ' : ' up · '}
                      {formatDuration(plan.return.mountainMinutes)} on snow
                      {openSummary(plan.operations, 'short') && ` · ${openSummary(plan.operations, 'short')} open`}
                      {plan.passCoverage
                        ? ' · on your pass'
                        : plan.ticket && ` · ${formatPrice(plan.ticket.adultDay, plan.ticket.currency)}`}
                    </>
                  ) : (
                    <>{shortTimingLabel(plan)}</>
                  )}
                </span>
                <span className="alt-tradeoffs">
                  {plan.tradeoffs.map((tradeoff) => (
                    <span
                      key={tradeoff.text}
                      className={`alt-tradeoff${tradeoff.better ? ' is-better' : ' is-worse'}`}
                    >
                      <span aria-hidden="true">{tradeoff.better ? '+' : '−'}</span> {tradeoff.text}
                    </span>
                  ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="linkbutton alts-all" onClick={onSeeAll}>
          See all {rankedCount} ranked
        </button>
        {alternatives.some(usesGoogleRouting) && <GoogleMapsAttribution />}
      </section>
    );
  },
);
