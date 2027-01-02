import { useMemo, useRef } from 'react';
import { PASS_LABELS } from '@/domain/mountain';
import { cannotMakeIt, type SkiDayPlan } from '@/domain/plan';
import { formatPrice, savingsVsWindow } from '@/domain/pricing';
import { planMoment } from '@/scene/conditions';
import { planTier } from '@/ui/scoreTier';
import { BasePeakConditions } from './BasePeakConditions';
import { BeforeYouGo } from './BeforeYouGo';
import { ConfidencePill, DataBadge } from './DataBadge';
import { MountainScene } from './MountainScene';
import { PlanActions } from './PlanActions';
import { RiskNotice } from './RiskNotice';
import { ScoreDial } from './ScoreDial';
import { SnowpackPanel } from './SnowpackPanel';
import { SnowTimeline } from './SnowTimeline';
import { YourDay } from './YourDay';

export interface RecommendationCardProps {
  plan: SkiDayPlan;
  /** One line on why this mountain beat the runner-up. */
  why?: string;
  /** A future day shows a projection rather than a call. */
  projected?: boolean;
  onCompare?: () => void;
  /** When the recommendation was computed, for the "updated N min ago" line. */
  generatedAt?: string;
  /** Present for today's plan: re-runs the recommendation. */
  onRefresh?: () => void;
  /** Present when today is over here: the same mountain, tomorrow. */
  onSeeTomorrow?: () => void;
  /** The mountain's snow as a picture to send, when there is a forecast to draw. */
  onShareSnow?: () => void;
  /** The current minute, so the age line ticks. */
  nowTick?: number;
}

/**
 * Says out loud what the badges only imply. LATER is a projection, and the
 * further out it reaches the more it is leaning on pattern rather than on any
 * particular model run — so the card says so in words, every time.
 */
function projectionNote(
  horizonDays: number,
  confidence: 'high' | 'medium' | 'low',
): string {
  const when =
    horizonDays <= 1
      ? 'tomorrow'
      : `${horizonDays} days out`;
  if (confidence === 'high') {
    return `A projection for ${when}, not a promise. Close enough in that the forecast is doing most of the work.`;
  }
  if (confidence === 'medium') {
    return `A projection for ${when}, not a promise. Expect the snow totals to move before then.`;
  }
  return `A projection for ${when}, not a promise. This far out we are leaning on pattern and history more than on any single forecast. Treat it as a shortlist, not a plan.`;
}

/**
 * The answer, in the order a half-awake skier asks for it:
 *
 *   where · how good · what could ruin it · when to leave, ski and bail · why
 *
 * Everything on this card earns its place by answering one of those. The
 * verdict outranks the decimal — a number is only decision support, and
 * "LET'S RIDE." is the actual output of the product.
 */
export function RecommendationCard({
  plan,
  why,
  projected = false,
  onCompare,
  generatedAt,
  onRefresh,
  onSeeTomorrow,
  onShareSnow,
  nowTick,
}: RecommendationCardProps) {
  const outOfReach = cannotMakeIt(plan);
  const ticket = plan.ticket;
  const offSeason = plan.offSeasonMessage;
  const allSourcesUnavailable =
    plan.dataSources.length > 0 && plan.dataSources.every((source) => source.status === 'unavailable');
  const windowRef = useRef<HTMLDivElement | null>(null);
  const moment = useMemo(() => planMoment(plan, nowTick ?? null), [plan, nowTick]);

  return (
    <section className="reccard" aria-labelledby="reccard-name">
      <MountainScene mountain={plan.mountain} moment={moment} windowRef={windowRef} ground="#0c1118" className="reccard-scene" />
      <div className="reccard-top">
        <div className="reccard-identity">
          {projected && <p className="eyebrow">Projected</p>}
          <h1 id="reccard-name" className="reccard-name">
            {plan.mountain.shortName}
          </h1>
          {/* "BECK" needs no gloss; "WP" does. Only spell it out when the
              short name isn't already the mountain's name. */}
          {plan.mountain.name.toUpperCase() !== plan.mountain.shortName.toUpperCase() && (
            <p className="reccard-fullname">
              {plan.mountain.name} · {plan.mountain.region}
            </p>
          )}
        </div>
        <div ref={windowRef} className="reccard-window" />
        <p className={`reccard-verdict${planTier(plan) ? '' : ' is-no'}`} role={offSeason ? 'status' : undefined}>
          {offSeason ? offSeason.line : plan.verdict}
        </p>
        {planTier(plan) && (
          <div className="reccard-scorewrap">
            <ScoreDial score={plan.score.score} label={`${plan.mountain.name} day score`} />
            <p className="reccard-scorelabel">Day score</p>
          </div>
        )}
      </div>

      <p className="reccard-headline">{offSeason ? offSeason.detail : (plan.noCall ?? (outOfReach ? plan.timingNote : plan.headline))}</p>
      {onSeeTomorrow && (
        <button type="button" className="button reccard-tomorrow" onClick={onSeeTomorrow}>
          See tomorrow here
        </button>
      )}

      <div className="reccard-badges">
        <DataBadge provenance={plan.provenance} allSourcesUnavailable={allSourcesUnavailable} />
        {planTier(plan) && <ConfidencePill level={plan.score.confidence} />}
      </div>

      {projected && !offSeason && (
        <p className="reccard-projection">
          {projectionNote(plan.provenance.horizonDays, plan.score.confidence)}
        </p>
      )}

      {planTier(plan) && <BeforeYouGo plan={plan} />}
      {/* What could ruin it, then the day itself, then why this one and the snow behind it. */}
      {!offSeason && <RiskNotice risks={plan.score.risks} className="reccard-risks" />}

      {offSeason || outOfReach ? null : plan.departure && plan.return ? (
        <YourDay plan={plan} />
      ) : (
        <p className="reccard-notiming">We can't time this day. See the notes below.</p>
      )}
      <PlanActions plan={plan} generatedAt={generatedAt} onRefresh={onRefresh} nowTick={nowTick} />

      <div className="reccard-why">
        <h2 className="eyebrow">{outOfReach ? 'Conditions there' : `Why ${plan.mountain.shortName}`}</h2>
        {offSeason ? (
          <p className="reccard-whyline">
            {plan.baseConditions
              ? "Base, peak and the 5-day snow cycle below are live for this mountain. There's just not a normal ski day to call right now."
              : "There's just not a normal ski day to call right now."}
          </p>
        ) : (
          <>
            {why && !outOfReach && <p className="reccard-whyline">{why}</p>}
            <ul className="reccard-reasons">
              {plan.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </>
        )}
        {onCompare && !offSeason && (
          <button type="button" className="linkbutton" onClick={onCompare}>
            Compare the alternatives ↓
          </button>
        )}
      </div>

      {!offSeason && plan.passCoverage && (
        <p className="reccard-ticket is-pass">
          <span className="reccard-ticket-label">Lift ticket</span>
          <span className="reccard-ticket-price">On your {PASS_LABELS[plan.passCoverage]}</span>
          <span className="reccard-ticket-note">{plan.passNote ?? 'No day ticket to buy.'}</span>
        </p>
      )}
      {!offSeason &&
        !plan.passCoverage &&
        (ticket ? (
          <p className="reccard-ticket">
            <span className="reccard-ticket-label">Lift ticket</span>
            <span className="reccard-ticket-price numeral">
              {formatPrice(ticket.adultDay, ticket.currency)}
            </span>
            <span className="reccard-ticket-note">
              {savingsVsWindow(ticket) > 8
                ? `${formatPrice(savingsVsWindow(ticket), ticket.currency)} under the window rate`
                : ticket.note}
            </span>
          </p>
        ) : (
          plan.ticketPurchaseUrl && (
            <p className="reccard-ticket">
              <span className="reccard-ticket-label">Lift ticket</span>
              <span className="reccard-ticket-note">
                <a href={plan.ticketPurchaseUrl} target="_blank" rel="noreferrer">
                  Buy at the resort
                </a>
              </span>
            </p>
          )
        ))}

      <div className="reccard-snow">
        <BasePeakConditions base={plan.baseConditions} peak={plan.peakConditions} />
        <SnowpackPanel
          snowpack={plan.snowpack}
          modelSnowDepthIn={plan.modelSnowDepthIn}
          demo={plan.provenance.source === 'demo'}
        />
        <SnowTimeline history={plan.snowHistory} />
        {onShareSnow && (
          <button type="button" className="linkbutton" onClick={onShareSnow} aria-haspopup="dialog">
            Share the snow
          </button>
        )}
      </div>
    </section>
  );
}
