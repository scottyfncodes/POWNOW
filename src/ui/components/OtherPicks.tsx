import type { OtherPick, SkiDayPlan } from '@/domain/plan';
import { tradeWords } from '@/engine/picks';
import { planTier } from '@/ui/scoreTier';

const KIND_LABEL = { snow: 'Better snow', easiest: 'Easiest day' } as const;

/** The days either side of the pick, each with what choosing it trades. Says so when there are none worth naming. */
export function OtherPicks({ best, picks, compared, onOpen }: {
  best: SkiDayPlan;
  picks: readonly OtherPick[];
  /** More than one mountain could have been the answer. */
  compared: boolean;
  onOpen: (mountainId: string) => void;
}) {
  if (picks.length === 0) {
    return compared ? <p className="otherpicks-none">Nothing else worth the trip has clearly better snow or an easier drive.</p> : null;
  }
  return (
    <section className="otherpicks" aria-labelledby="otherpicks-heading">
      <h2 id="otherpicks-heading" className="otherpicks-heading">
        Instead of {best.mountain.shortName}
      </h2>
      <ul className="otherpicks-list">
        {picks.map((pick) => (
          <li key={pick.plan.mountain.id}>
            <button type="button" className="otherpick" onClick={() => onOpen(pick.plan.mountain.id)}>
              <span className="otherpick-kind">{pick.kinds.map((kind, index) => (index > 0 ? KIND_LABEL[kind].toLowerCase() : KIND_LABEL[kind])).join(', ')}</span>
              <span className="otherpick-name">{pick.plan.mountain.name}</span>
              <span className={`otherpick-score numeral is-${planTier(pick.plan)}`}>{pick.plan.score.score.toFixed(1)}</span>
              <span className="otherpick-trade">{tradeWords(pick, best)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
