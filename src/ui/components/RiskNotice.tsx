import type { DayRisk } from '@/domain/risk';

const SOURCE_LABEL: Record<DayRisk['source'], string> = {
  forecast: 'Forecast',
  'lift report': 'Lift report',
  NWS: 'NWS',
  'road report': 'Road report',
  'live traffic': 'Live traffic',
};

/**
 * What could ruin the day, said before anything else is. Renders nothing on a
 * day with no risk, so its presence is itself the signal. Serious risks lead
 * and set the tone ("WATCH OUT"); a day with only cautions reads "HEADS UP".
 * Each line names its source, because a warning without one is a rumour.
 */
export function RiskNotice({ risks, className = '' }: { risks: DayRisk[]; className?: string }) {
  const lead = risks[0];
  if (!lead) return null;
  const serious = lead.severity === 'serious';
  return (
    <section
      className={`risknotice ${serious ? 'is-serious' : 'is-caution'} ${className}`.trim()}
      aria-label={serious ? 'Watch out: what could ruin the day' : 'Heads up: what could affect the day'}
    >
      <p className="risknotice-eyebrow">{serious ? 'Watch out' : 'Heads up'}</p>
      <ul className="risknotice-list">
        {risks.map((risk) => (
          <li key={`${risk.key}-${risk.title}`} className={`risknotice-item is-${risk.severity}`}>
            <span className="risknotice-title">{risk.title}</span>
            <span className="risknotice-detail">
              {risk.detail}
              <span className="srctag">{SOURCE_LABEL[risk.source]}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
