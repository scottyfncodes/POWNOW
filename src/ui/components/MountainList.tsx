import { PASS_LABELS, type Mountain, type PassAffiliation } from '@/domain/mountain';
import type { SnowOutlooks } from '@/engine/snowOutlook';
import { SnowOutlook } from '@/ui/components/SnowOutlook';
import { tierFor } from '@/ui/scoreTier';

/** One mountain's score for today, as the engine scored it from the rider's starting point. */
export interface ListScore {
  score: number;
  /** Off season: the score stands, but it isn't a verdict worth a colour. */
  offSeason: boolean;
  /** "12 of 24 lifts · 40 of 147 runs open", only from a real report; `null` when there isn't one. */
  open: string | null;
}

/**
 * What the list knows about today's scores: still being worked out, worked
 * out (a mountain missing from `byId` is out of reach from the origin), or
 * unavailable because the ranking itself failed.
 */
export type ListScores =
  | { status: 'loading' }
  | { status: 'ready'; byId: Record<string, ListScore>; originName: string }
  | { status: 'error' };

/** Every mountain's five-day snow forecast: loading, loaded, or the whole request failed. */
export type ListSnow = { status: 'loading' } | { status: 'ready'; byId: SnowOutlooks } | { status: 'error' };

export interface MountainListProps {
  mountains: Mountain[];
  onSelectMountain: (mountainId: string) => void;
  /** Overrides the list's accessible name, e.g. when a filter has narrowed it. */
  label?: string;
  /** Today's 0–10 score per mountain. Omitted, the cards show no score at all. */
  scores?: ListScores;
  /** The last day and the next five of snow per mountain. Omitted, the cards show no snow. */
  snow?: ListSnow;
  /** The passes the rider holds: those lead the card's pass line and are marked as theirs. */
  myPasses?: PassAffiliation[];
}

function ScoreBadge({ mountain, scores }: { mountain: Mountain; scores: ListScores }) {
  if (scores.status === 'loading') {
    return (
      <span className="mountainlist-score is-loading" aria-label="Score loading">
        <span className="numeral">…</span>
      </span>
    );
  }
  const entry = scores.status === 'ready' ? scores.byId[mountain.id] : undefined;
  if (!entry) {
    const why = scores.status === 'ready' ? `Out of range from ${scores.originName}` : 'Score unavailable';
    return (
      <span className="mountainlist-score is-none" aria-label={why} title={why}>
        {scores.status === 'ready' ? 'Too far' : <span className="numeral">–</span>}
      </span>
    );
  }
  const tier = entry.offSeason ? 'off' : tierFor(entry.score);
  const shown = entry.score.toFixed(1);
  return (
    <span className={`mountainlist-score is-${tier}`} aria-label={`Score for today: ${shown} out of 10`}>
      <span className="numeral">{shown}</span>
      <span className="mountainlist-score-of">/10</span>
    </span>
  );
}

/**
 * The directory: every mountain A to Z, each card only what changes from day
 * to day and helps decide. Today's score, the last 24 hours of snow and the
 * next five, what's open (from a real lift report only), and the passes, with
 * the rider's own first. What never changes (vertical, acres, summit, the
 * character line) lives on the mountain's profile, one tap away.
 */
export function MountainList({ mountains, onSelectMountain, label, scores, snow, myPasses = [] }: MountainListProps) {
  const sorted = [...mountains].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <ul className="mountainlist" aria-label={label ?? `${sorted.length} mountains, alphabetical`}>
      {sorted.map((mountain) => {
        const outlook =
          snow?.status === 'ready'
            ? (snow.byId[mountain.id] ?? { status: 'unavailable' as const, reason: 'No forecast.', provider: 'none' })
            : snow?.status === 'error'
              ? { status: 'unavailable' as const, reason: 'Forecast request failed.', provider: 'none' }
              : undefined;
        const open = scores?.status === 'ready' ? (scores.byId[mountain.id]?.open ?? null) : null;
        const passes = [...mountain.passAffiliations].sort((a, b) => Number(myPasses.includes(b)) - Number(myPasses.includes(a)));
        return (
          <li key={mountain.id}>
            <button type="button" className="mountainlist-row" onClick={() => onSelectMountain(mountain.id)}>
              <span className="mountainlist-top">
                <span className="mountainlist-name">{mountain.name}</span>
                <span className="mountainlist-region">
                  {mountain.region}, {mountain.state}
                </span>
                {scores && <ScoreBadge mountain={mountain} scores={scores} />}
              </span>
              {snow && (
                <span className="mountainlist-snow">
                  <RecentSnowCell outlook={outlook} />
                  <SnowOutlook outlook={outlook} />
                </span>
              )}
              {open && <span className="mountainlist-open numeral">{open}</span>}
              <span className="mountainlist-passes">
                {passes.map((pass) => (
                  <span key={pass} className={`mountainlist-pass${myPasses.includes(pass) ? ' is-mine' : ''}`}>
                    {myPasses.includes(pass) ? `Your ${PASS_LABELS[pass]}` : PASS_LABELS[pass]}
                  </span>
                ))}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The model's last 24 hours, labelled as the model's; a dash, never zero, when it has none. */
function RecentSnowCell({ outlook }: { outlook: Parameters<typeof SnowOutlook>[0]['outlook'] }) {
  const recent = outlook?.status === 'ok' ? (outlook.data.recent ?? null) : null;
  const value = outlook === undefined ? '…' : recent ? `${recent.last24hIn.toFixed(1)}″` : '–';
  return (
    <span
      className={`mountainlist-recent${recent && recent.last24hIn >= 4 ? ' is-big' : ''}`}
      role="img"
      aria-label={recent ? `Last 24 hours, by the weather model: ${recent.last24hIn.toFixed(1)} inches` : 'Last 24 hours: no reading'}
    >
      <span className="mountainlist-recent-label" aria-hidden="true">
        24 hr
      </span>
      <span className="mountainlist-recent-value numeral" aria-hidden="true">
        {value}
      </span>
      <span className="mountainlist-recent-src" aria-hidden="true">
        Model
      </span>
    </span>
  );
}
