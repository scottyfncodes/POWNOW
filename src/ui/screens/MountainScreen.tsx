import type { ReactNode } from 'react';
import { findMountain } from '@/data/mountains';
import { mountainProfileFor } from '@/data/mountainProfiles';
import { passOn } from '@/data/passes';
import { type DateKey, dayInWords, formatDateLabel, relativeDateLabel } from '@/domain/dates';
import type { Origin } from '@/domain/mountain';
import type { Recommendation } from '@/domain/plan';
import type { ProviderRegistry } from '@/providers/types';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import { StartAsk } from '@/ui/components/StartAsk';
import type { ClockState } from '@/ui/hooks/useClock';
import type { RiderSettings } from '@/ui/hooks/usePreferences';
import type { AsyncState } from '@/ui/hooks/useRecommendation';
import { ErrorScreen } from './ErrorScreen';
import { FactsView } from './FactsView';
import { LoadingScreen } from './LoadingScreen';
import { PlanView } from './PlanView';

export interface MountainScreenProps {
  mountainId: string;
  registry: ProviderRegistry;
  state: AsyncState<Recommendation> & { reload: () => void };
  clock: ClockState;
  date: DateKey;
  settings: RiderSettings;
  /** `null` until the rider has said where they start. */
  origin: Origin | null;
  onOriginChange: (origin: Origin) => void;
  onBack: () => void;
  /** Switching to another mountain's day, from the alternatives. */
  onSelectMountain: (mountainId: string) => void;
  /** The whole ranking for the day this page is about. */
  onSeeRanking: () => void;
  onSeeTomorrow: () => void;
}

/**
 * A mountain's one page, whichever door you came in: the ranking, the snow,
 * the map or a link. It leads with the day there, from the same `SkiDayPlan`
 * the ranking computed, so a mountain never has two different days. Where
 * there is no day to plan (nobody has said where they start, or the ranking
 * left it out) it says so and shows the mountain itself.
 */
export function MountainScreen({
  mountainId,
  registry,
  state,
  clock,
  date,
  settings,
  origin,
  onOriginChange,
  onBack,
  onSelectMountain,
  onSeeRanking,
  onSeeTomorrow,
}: MountainScreenProps) {
  const mountain = findMountain(mountainId) ?? null;
  const isToday = date === clock.today;

  if (!mountain) {
    return <ErrorScreen message={`We don't know a mountain called "${mountainId}".`} onBack={onBack} />;
  }

  if (origin && (state.status === 'loading' || state.status === 'idle')) {
    return (
      <main>
        <LoadingScreen label={`Checking ${mountain.name}, the snow and the roads`} />
      </main>
    );
  }

  const dayLabel = isToday ? formatDateLabel(date) : relativeDateLabel(date, clock.today);
  const page = (body: ReactNode, day: string | null) => (
    <div className="screen">
      <ScreenHeader onBack={onBack} title={mountain.shortName} right={day && <span className="screenhead-date">{day}</span>} />
      <div role="main" className="screen-body shell">
        {body}
      </div>
    </div>
  );
  const facts = (instead: ReactNode) =>
    page(
      <FactsView mountain={mountain} registry={registry} clock={clock} origin={origin}>
        {instead}
      </FactsView>,
      null,
    );

  if (!origin) {
    return facts(<StartAsk why="When to leave, the drive and when to head home are all timed from there." onChange={onOriginChange} />);
  }

  if (state.status !== 'ready') {
    return facts(
      <section className="panel mountainscreen-nocall" role="alert">
        <p>We can't plan a day here right now. {state.status === 'error' && state.message}</p>
        <button type="button" className="button picks-retry" onClick={state.reload}>
          Try again
        </button>
      </section>,
    );
  }

  const recommendation = state.data;
  const plan = recommendation.all.find((candidate) => candidate.mountain.id === mountain.id) ?? null;

  if (!plan) {
    // Ranked out, not broken: the mountain exists, this rider's day just
    // doesn't include it. Say which rule kept it out, then show what we know.
    const pass = passOn(mountain, settings.passes, date);
    const start = origin.id === 'gps' ? 'you' : origin.shortName;
    const reason =
      settings.onlyMyPasses && settings.passes.length > 0 && !pass?.covers
        ? `${pass?.note ? `${pass.note} You` : "it isn't on a pass you hold, and you"} asked to see only mountains on your pass.`
        : `it's too far from ${start} for a day trip.`;
    return facts(
      <section className="panel mountainscreen-nocall">
        <p>
          Not in your ranking for {dayInWords(date, clock.today)}: {reason}
        </p>
        <button type="button" className="linkbutton" onClick={onSeeRanking}>
          See the mountains that are
        </button>
      </section>,
    );
  }

  return page(
    <PlanView
      recommendation={recommendation}
      plan={plan}
      profile={mountainProfileFor(mountain.id)}
      today={clock.today}
      now={isToday ? clock.now : null}
      projected={!isToday}
      onRefresh={isToday ? state.reload : undefined}
      onSelectMountain={onSelectMountain}
      onSeeRanking={onSeeRanking}
      onSeeTomorrow={onSeeTomorrow}
    />,
    dayLabel,
  );
}
