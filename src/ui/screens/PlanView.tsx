import { useCallback, useMemo, useRef, useState } from 'react';
import type { DateKey } from '@/domain/dates';
import type { MountainProfile as MountainReference } from '@/domain/mountainProfile';
import type { Recommendation, SkiDayPlan } from '@/domain/plan';
import type { MinuteOfDay } from '@/domain/time';
import { planSummary } from '@/engine/explain';
import { AlertBanner } from '@/ui/components/AlertBanner';
import { AlternativeList } from '@/ui/components/AlternativeList';
import { Caveats } from '@/ui/components/Caveats';
import { DataSources } from '@/ui/components/DataSources';
import { DepartureWhatIf } from '@/ui/components/DepartureWhatIf';
import { FactorBreakdown } from '@/ui/components/FactorBreakdown';
import { GetTherePanel } from '@/ui/components/GetTherePanel';
import { usesGoogleRouting } from '@/ui/components/GoogleMapsAttribution';
import { MountainProfilePanel } from '@/ui/components/MountainProfilePanel';
import { MountainStats } from '@/ui/components/MountainStats';
import { ParkingPanel } from '@/ui/components/ParkingPanel';
import { RecommendationCard } from '@/ui/components/RecommendationCard';
import { ReturnPlanner } from '@/ui/components/ReturnPlanner';
import { SnowClockPanel } from '@/ui/components/SnowClockPanel';
import { TravelOutlookPanel } from '@/ui/components/TravelOutlook';
import { TrailMapPanel } from '@/ui/components/TrailMapPanel';
import { planTier } from '@/ui/scoreTier';
import { ShareSheet } from '@/ui/share/ShareSheet';

export interface PlanViewProps {
  recommendation: Recommendation;
  /** The mountain this page is about, out of that ranking. */
  plan: SkiDayPlan;
  /** Its researched reference; `null` when nobody has researched it yet, which the panels say. */
  profile: MountainReference | null;
  today: DateKey;
  now: MinuteOfDay | null;
  projected: boolean;
  /** Present for today's plan: re-runs the recommendation. */
  onRefresh?: () => void;
  onSelectMountain: (mountainId: string) => void;
  onSeeRanking: () => void;
  onSeeTomorrow: () => void;
}

/** Enough to weigh the pick against; the ranking itself is the page this one opened from. */
const ALTERNATIVES_SHOWN = 3;

/**
 * A mountain's day, then the mountain: the answer and the timings behind it,
 * how to get there, what else was close and how the score was built, and
 * after that the facts that are the same on any day.
 */
export function PlanView({ recommendation, plan, profile, today, now, projected, onRefresh, onSelectMountain, onSeeRanking, onSeeTomorrow }: PlanViewProps) {
  const [showFactors, setShowFactors] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [sharingSnow, setSharingSnow] = useState(false);
  const alternativesRef = useRef<HTMLElement | null>(null);

  const scrollToAlternatives = useCallback(() => {
    const node = alternativesRef.current;
    if (!node) return;

    // Smooth scrolling is the nicety; moving focus is the part that matters,
    // because it is what makes the jump work for keyboard and screen-reader
    // users rather than only for people who can watch the page slide. So the
    // scroll is optional, and where it is unavailable focus does the scrolling
    // instead of being told to suppress it.
    const canScroll = typeof node.scrollIntoView === 'function';
    if (canScroll) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    node.focus({ preventScroll: canScroll });
  }, []);

  const snowCard = useMemo(
    () => ({ mountain: plan.mountain, snow: plan.snowHistory, today, usingDemoData: recommendation.usingDemoData, host: window.location.host }),
    [plan.mountain, plan.snowHistory, today, recommendation.usingDemoData],
  );

  const { best } = recommendation;
  const isBest = plan.mountain.id === best.mountain.id;
  const nobodyWon = recommendation.noneConfirmedOpen || recommendation.cannotMake !== null;
  const better = `${best.mountain.shortName} is still the better overall day.`;
  // On a day nobody can have, the other mountains are not alternatives.
  const others = recommendation.cannotMake ? [] : recommendation.all.filter((candidate) => candidate.mountain.id !== plan.mountain.id);

  return (
    <div className="planview stack">
      <p className="visually-hidden" role="status">
        {planSummary(plan)}
      </p>

      {/* Warnings already named in the risk notice aren't repeated here. */}
      <AlertBanner
        alerts={plan.alerts.filter((alert) => !plan.score.risks.some((risk) => risk.key === 'alert' && risk.title === alert.event))}
      />

      <RecommendationCard
        plan={plan}
        projected={projected}
        why={isBest || nobodyWon ? recommendation.comparison : better}
        onCompare={others.length > 0 ? scrollToAlternatives : undefined}
        generatedAt={recommendation.generatedAt}
        onRefresh={onRefresh}
        onSeeTomorrow={plan.isToday && plan.timingIssue === 'too-late' ? onSeeTomorrow : undefined}
        onShareSnow={plan.snowHistory ? () => setSharingSnow(true) : undefined}
        nowTick={now ?? undefined}
      />

      <TravelOutlookPanel plan={plan} />

      <DepartureWhatIf plan={plan} />

      <ReturnPlanner plan={plan} now={now} />

      <SnowClockPanel
        clock={plan.snowClock}
        snowState={plan.snowState}
        firstTurn={plan.departure?.firstTurn ?? null}
        leaveAt={plan.return?.departure ?? null}
        googleRouted={usesGoogleRouting(plan)}
        now={plan.isToday ? now : null}
      />

      <GetTherePanel plan={plan} />

      <ParkingPanel parking={plan.parking} rule={plan.parkingRule} />

      <AlternativeList
        ref={alternativesRef}
        alternatives={others.slice(0, ALTERNATIVES_SHOWN)}
        comparison={nobodyWon ? recommendation.comparison : isBest ? `The next best after ${plan.mountain.shortName}.` : better}
        rankedCount={recommendation.all.length}
        onSelect={onSelectMountain}
        onSeeAll={onSeeRanking}
      />

      <section className="panel">
        <button
          type="button"
          className="disclosure"
          onClick={() => setShowFactors((value) => !value)}
          aria-expanded={showFactors}
        >
          <span className="section-title">
            {planTier(plan) === null ? 'How the score would be built' : `How we got ${plan.score.score.toFixed(1)}`}
          </span>
          <span aria-hidden="true">{showFactors ? '−' : '+'}</span>
        </button>
        {showFactors && <FactorBreakdown score={plan.score} />}
      </section>

      <section className="panel">
        <button
          type="button"
          className="disclosure"
          onClick={() => setShowSources((value) => !value)}
          aria-expanded={showSources}
        >
          <span className="section-title">Where this data came from</span>
          <span aria-hidden="true">{showSources ? '−' : '+'}</span>
        </button>
        {showSources && <DataSources sources={plan.dataSources} />}
      </section>

      <Caveats items={plan.caveats.filter((caveat) => caveat !== plan.timingNote)} />

      <TrailMapPanel mountain={plan.mountain} trailMap={profile?.trailMap ?? null} />

      <MountainStats mountain={plan.mountain} />

      <MountainProfilePanel mountain={plan.mountain} profile={profile} />

      {sharingSnow && <ShareSheet data={snowCard} onClose={() => setSharingSnow(false)} />}
    </div>
  );
}
