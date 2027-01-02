import { useMemo, useRef } from 'react';
import { openSummary } from '@/domain/conditions';
import { PASS_LABELS } from '@/domain/mountain';
import type { SkiDayPlan } from '@/domain/plan';
import type { MinuteOfDay } from '@/domain/time';
import { formatPrice } from '@/domain/pricing';
import { formatClock, formatDuration } from '@/domain/time';
import { SNOW_STATE_LABEL } from '@/engine/snowState';
import { planMoment } from '@/scene/conditions';
import { BeforeYouGo } from './BeforeYouGo';
import { DayWindows } from './DayWindows';
import { MountainScene } from './MountainScene';
import { RiskNotice } from './RiskNotice';
import { ScoreDial } from './ScoreDial';
import { OutlookLine, risksBesideOutlook } from './TravelOutlook';
import { planTier } from '@/ui/scoreTier';
import { shortTimingLabel } from './timingLabel';
import { EstimateTag, isEstimatedDrive } from '@/ui/components/DriveSource';

export interface MountainCardProps {
  plan: SkiDayPlan;
  /** 1-based position in the ranking. */
  rank: number;
  /** Why this one beat the runner-up — only the winner carries it. */
  why?: string;
  /** Nothing in reach is worth the drive: this is only the least bad, and never wears BEST. */
  leastBad?: boolean;
  /** A future day: the score is a projection, and the card says so. */
  projected?: boolean;
  /** The current minute, for the light on today's mountains. */
  now?: MinuteOfDay | null;
  onOpen: () => void;
}

/**
 * One mountain's day at a glance, in the order a half-awake skier asks:
 * where, how good, what the snow's doing, when to leave, what it costs.
 * Every number is the same one the full plan shows — this is the plan's
 * cover, not a second summary — and the whole card is the button that opens
 * it. The ranking already put the winner first; the card only says so, and
 * says what could ruin that day before it says why it won.
 */
export function MountainCard({ plan, rank, why, leastBad = false, projected = false, now = null, onOpen }: MountainCardProps) {
  const offSeason = plan.offSeasonMessage;
  // A closed or uncallable mountain is never labelled BEST, even when it tops the list.
  const best = rank === 1 && planTier(plan) !== null;
  const showsFullName = plan.mountain.name.toUpperCase() !== plan.mountain.shortName.toUpperCase();
  // The winner answers all three questions on its face: where, when to leave, when to head home.
  const timed = best && plan.departure !== null && plan.return !== null;
  const windowRef = useRef<HTMLSpanElement | null>(null);
  const moment = useMemo(() => planMoment(plan, now), [plan, now]);

  return (
    <li className="mcard-item">
      <button
        type="button"
        className={`mcard${best ? ' is-best' : ''}${leastBad ? ' is-leastbad' : ''}${offSeason ? ' is-offseason' : ''}`}
        onClick={onOpen}
      >
        <MountainScene mountain={plan.mountain} moment={moment} windowRef={windowRef} ground="#0c1118" className="mcard-scene" />
        <span className="mcard-rank">{best ? (leastBad ? 'LEAST BAD' : projected ? 'BEST BET' : 'BEST') : `#${rank}`}</span>

        <span className="mcard-head">
          <span className="mcard-names">
            <span className="mcard-name">{plan.mountain.shortName}</span>
            <span className="mcard-fullname">
              {showsFullName ? `${plan.mountain.name} · ` : ''}
              {plan.mountain.region}
            </span>
          </span>
          {planTier(plan) && (
            <span className="mcard-score">
              <ScoreDial score={plan.score.score} size="sm" label={`${plan.mountain.name} day score`} />
            </span>
          )}
        </span>

        <span ref={windowRef} className="mcard-window" />

        {/* The call and the alarm clock, side by side: the two things you open this for. */}
        <span className="mcard-call">
          <span className="mcard-verdict">{offSeason ? offSeason.line : plan.verdict}</span>
          {!offSeason && !timed && (
            <span className="mcard-leave">
              <span className="mcard-leave-time numeral">
                {plan.departure ? `Leave ${formatClock(plan.departure.departure)}` : shortTimingLabel(plan)}
              </span>
              {plan.departure && (
                <span className="mcard-leave-drive numeral">
                  {formatDuration(plan.departure.driveMinutes)} drive
                  {isEstimatedDrive(plan) && <EstimateTag />}
                </span>
              )}
            </span>
          )}
        </span>
        {timed && <DayWindows plan={plan} />}
        {best && <BeforeYouGo plan={plan} />}
        {best && <OutlookLine plan={plan} />}
        {best && <RiskNotice risks={risksBesideOutlook(plan)} className="mcard-risks" />}
        {why && <span className="mcard-why">{why}</span>}

        {!offSeason && (
          <dl className="mcard-stats">
            <div>
              <dt>Snow</dt>
              <dd>
                {plan.freshSnowIn == null
                  ? 'Feed down'
                  : plan.freshSnowIn > 0
                    ? `${plan.freshSnowIn.toFixed(plan.freshSnowIn < 10 ? 1 : 0)}" overnight`
                    : SNOW_STATE_LABEL[plan.snowState]}
              </dd>
            </div>
            <div>
              <dt>On snow</dt>
              <dd className="numeral">{plan.return ? formatDuration(plan.return.mountainMinutes) : '–'}</dd>
            </div>
            <div>
              <dt>Open</dt>
              <dd className="numeral">{openSummary(plan.operations, 'short') ?? 'No lift report'}</dd>
            </div>
            <div>
              <dt>Ticket</dt>
              <dd className="numeral">
                {plan.passCoverage
                  ? `On your ${PASS_LABELS[plan.passCoverage]}`
                  : plan.ticket
                    ? formatPrice(plan.ticket.adultDay, plan.ticket.currency)
                    : 'Unavailable'}
              </dd>
            </div>
          </dl>
        )}

        {!best && !offSeason && plan.tradeoffs.length > 0 && (
          <span className="mcard-tradeoffs">
            {plan.tradeoffs.map((tradeoff) => (
              <span key={tradeoff.text} className={`alt-tradeoff${tradeoff.better ? ' is-better' : ' is-worse'}`}>
                <span aria-hidden="true">{tradeoff.better ? '+' : '−'}</span> {tradeoff.text}
              </span>
            ))}
          </span>
        )}

        <span className="mcard-cta">{offSeason ? 'See the mountain' : 'Full day plan'} →</span>
      </button>
    </li>
  );
}
