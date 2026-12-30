import { useMemo } from 'react';
import type { RiderPreferences } from '@/config/weights';
import { MOUNTAINS } from '@/data/mountains';
import { type DateKey, monthDay, weekdayLong, weekdayShort } from '@/domain/dates';
import type { Origin } from '@/domain/mountain';
import type { ConfidenceLevel } from '@/domain/provenance';
import { at } from '@/domain/time';
import { type DayProjection, projectRange } from '@/engine/future';
import { RANGE_TRAFFIC_REASON, withoutLiveTraffic } from '@/providers/live/unavailable';
import type { ProviderRegistry } from '@/providers/types';
import { Caveats } from '@/ui/components/Caveats';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import type { ClockState } from '@/ui/hooks/useClock';
import { useAsync } from '@/ui/hooks/useRecommendation';
import { planTier } from '@/ui/scoreTier';
import { type DayRange, rangesFrom } from './dayRanges';
import { ErrorScreen } from './ErrorScreen';
import { LoadingScreen } from './LoadingScreen';

const CONFIDENCE: Record<ConfidenceLevel, string> = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };

export interface LaterScreenProps {
  registry: ProviderRegistry;
  clock: ClockState;
  origin: Origin;
  preferences: RiderPreferences;
  range: DayRange['key'];
  onRangeChange: (range: DayRange['key']) => void;
  /** That day's own ranking, on the page. */
  onOpenDay: (date: DateKey) => void;
  onBack: () => void;
}

/**
 * Several days compared: the best mountain on each, and which day to bet on.
 * Same engine, same question, with the forecast uncertainty said out loud,
 * so a projection never gets dressed as a promise. A day opens its own
 * ranking on the page, the one place a day is ever ranked.
 */
export function LaterScreen({ registry, clock, origin, preferences, range, onRangeChange, onOpenDay, onBack }: LaterScreenProps) {
  const ranges = useMemo(() => rangesFrom(clock.today), [clock.today]);
  const { dates, label } = ranges.find((candidate) => candidate.key === range) ?? ranges[0]!;

  // A range would spend a day's Google routing budget per day shown: it ranks on everything but live traffic.
  const rangeRegistry = useMemo(() => withoutLiveTraffic(registry, RANGE_TRAFFIC_REASON), [registry]);

  const state = useAsync(
    () =>
      projectRange(rangeRegistry, {
        mountains: MOUNTAINS,
        origin,
        dates,
        today: clock.today,
        now: at(6, 0),
        preferences,
      }),
    [origin.id, origin.coordinates.lat, origin.coordinates.lon, clock.today, dates.join(','), preferences],
    { minimumMs: 1400 },
  );

  if (state.status === 'error') {
    return <ErrorScreen message={state.message} onRetry={state.reload} onBack={onBack} />;
  }

  const projection = state.status === 'ready' ? state.data : null;
  const bet = projection?.bestBet ?? null;

  return (
    <div className="screen">
      <ScreenHeader onBack={onBack} title="COMPARE DAYS" />
      <div role="main" className="screen-body shell stack laterscreen">
        <div className="daypicker scroll-x" role="group" aria-label="Which days">
          {ranges.map((candidate) => (
            <button
              key={candidate.key}
              type="button"
              className={`filterchip${candidate.key === range ? ' is-active' : ''}`}
              aria-pressed={candidate.key === range}
              onClick={() => onRangeChange(candidate.key)}
            >
              {candidate.label}
            </button>
          ))}
        </div>

        {!projection ? (
          <LoadingScreen label="Projecting the ski days" />
        ) : (
          <>
            <section aria-labelledby="range-heading">
              <h1 id="range-heading" className="visually-hidden">
                {label}, compared
              </h1>
              {bet ? (
                <p className="snowscreen-lead">
                  {weekdayLong(bet.date)}, {monthDay(bet.date)} looks best: {bet.recommendation.best.mountain.name}.
                </p>
              ) : (
                <p className="snowscreen-lead">No day here is worth calling yet.</p>
              )}
              {bet && (
                <p className="laterscreen-sure">
                  {bet.recommendation.best.score.score.toFixed(1)} projected, {bet.confidence} confidence.
                </p>
              )}
            </section>
            <ol className="dayrows" aria-label="Best mountain by day">
              {projection.days.map((day) => (
                <DayRow key={day.date} day={day} isBet={day === bet} onOpen={() => onOpenDay(day.date)} />
              ))}
            </ol>
            <p className="snowscreen-note">
              A projection, not a promise. The further out a day is, the more its score leans on pattern than on any one forecast, so the
              pick weighs how sure each score is and not only how high.
            </p>
            <Caveats items={projection.caveats} />
          </>
        )}
      </div>
    </div>
  );
}

function DayRow({ day, isBet, onOpen }: { day: DayProjection; isBet: boolean; onOpen: () => void }) {
  const { best, noneConfirmedOpen, cannotMake, comparison } = day.recommendation;
  const tier = noneConfirmedOpen || cannotMake ? null : planTier(best);
  return (
    <li>
      <button type="button" className={`dayrow${isBet ? ' is-bet' : ''}`} onClick={onOpen}>
        <span className="dayrow-day">
          <span className="dayrow-dow">{weekdayShort(day.date)}</span>
          <span className="dayrow-date">{monthDay(day.date)}</span>
        </span>
        <span className="dayrow-pick">
          <span className="dayrow-name">{tier ? best.mountain.name : 'No call'}</span>
          <span className="dayrow-sure">{tier ? CONFIDENCE[day.confidence] : comparison}</span>
        </span>
        <span className={`snowrow-amount numeral ${tier ? `is-${tier}` : 'is-level-0'}`}>
          {tier ? (
            <>
              {best.score.score.toFixed(1)}
              <span className="visually-hidden"> out of 10</span>
            </>
          ) : (
            '–'
          )}
        </span>
      </button>
    </li>
  );
}
