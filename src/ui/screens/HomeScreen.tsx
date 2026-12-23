import { type CSSProperties, useMemo, useRef } from 'react';
import { resolveEnvironment } from '@/config/env';
import { LiveTrafficCheck } from '@/ui/components/LiveTrafficCheck';
import { type DateKey, relativeDateLabel } from '@/domain/dates';
import { MOUNTAINS } from '@/data/mountains';
import type { Mountain, Origin } from '@/domain/mountain';
import type { Recommendation, SkiDayPlan } from '@/domain/plan';
import { formatClock, formatDuration } from '@/domain/time';
import { SNOW_STATE_LABEL } from '@/engine/snowState';
import { planMoment, sceneMoment } from '@/scene/conditions';
import { MountainScene } from '@/ui/components/MountainScene';
import { RiskNotice } from '@/ui/components/RiskNotice';
import { ScoreDial } from '@/ui/components/ScoreDial';
import { shortTimingLabel } from '@/ui/components/timingLabel';
import { Wordmark } from '@/ui/components/Wordmark';
import type { ClockState } from '@/ui/hooks/useClock';
import type { AsyncState } from '@/ui/hooks/useRecommendation';
import { GoogleMapsAttribution, usesGoogleRouting } from '@/ui/components/GoogleMapsAttribution';
import { EstimateTag, isEstimatedDrive } from '@/ui/components/DriveSource';

/** Before there is a pick: a mountain shaped like none in the app, so the wait never shows a place that then changes. */
const UNNAMED: Mountain = { ...MOUNTAINS[0]!, id: 'before-the-call' };
const NO_FORECAST = { hourly: null, depthIn: null, freshIn: null, summitWindMph: null };

export interface HomeScreenProps {
  /** The one `recommend()` call the app owns — the home reads its winner. */
  state: AsyncState<Recommendation> & { reload: () => void };
  clock: ClockState;
  date: DateKey;
  origin: Origin;
  usingDemoData: boolean;
  /** SEE WHY: the pick's whole day on its own screen. */
  onOpenMountain: (mountainId: string) => void;
  /** When nothing is open: the directory, with each mountain's opening day. */
  onBrowse: () => void;
}

/**
 * The answer, first. POW NOW's whole promise is one call — best mountain,
 * which day, why — so the home screen is that call: the pick, the verdict,
 * the three facts behind it (snow, lifts, the drive), and one button to see
 * the day it adds up to. The map is one tap over for everyone who wants to
 * browse instead. The wordmark is the header now, not the button.
 *
 * While the engine is working the same layout shows as a skeleton, so the
 * answer lands in place instead of jumping the page; when it fails, the
 * failure is one line under the hero, never a box in front of it. Where the
 * numbers come from lives behind Sources on All mountains.
 */
export function HomeScreen({ state, clock, date, origin, usingDemoData, onOpenMountain, onBrowse }: HomeScreenProps) {
  const environment = resolveEnvironment();
  // Only a separately hosted proxy naps; a same-origin one has nothing to warn about.
  const remoteProxy = environment.proxyConfigured && environment.trafficApiBaseUrl !== '';
  // Live traffic is a rider's choice, offered only where a proxy with the key can answer it.
  const liveCheck = environment.dataMode === 'live' && environment.proxyConfigured && date === clock.today;

  const best = state.status === 'ready' ? state.data.best : null;
  // Everything in reach closed or not open yet: say that, never dress the first closed mountain up as a pick.
  const noneOpen = state.status === 'ready' && state.data.noneConfirmedOpen;
  // No forecast to call the day on: the useful action is to ask again, not to browse opening days.
  const weatherOut = state.status === 'ready' && state.data.noCallCause === 'weather';
  const loading = state.status === 'loading' || state.status === 'idle';
  const dayLabel = relativeDateLabel(date, clock.today);
  const from = origin.id === 'gps' ? 'your location' : origin.shortName;

  const windowRef = useRef<HTMLDivElement | null>(null);
  const moment = useMemo(
    () => (best ? planMoment(best, clock.now) : sceneMoment(UNNAMED, clock.today, clock.now, NO_FORECAST)),
    [best, clock.now, clock.today],
  );
  const heading = best && noneOpen ? (weatherOut ? 'NO CALL YET.' : 'NOT YET.') : best ? best.mountain.shortName : null;
  // The name is sized to its longest word, so KEYSTONE or TELLURIDE never breaks mid-word on a phone.
  const longestWord = heading ? Math.max(...heading.split(noneOpen ? /$/ : /\s+/).map((word) => word.length)) : undefined;

  return (
    <main className="home">
      <MountainScene mountain={best?.mountain ?? UNNAMED} moment={moment} windowRef={windowRef} className="home-scene" />
      <div className="home-inner shell">
        <header className="home-head">
          <div className="home-brand">
            <Wordmark />
            <p className="home-tagline">Find your best mountain day.</p>
          </div>
        </header>

        <section className="home-hero" aria-busy={loading} aria-labelledby="home-pick">
          <p className="home-eyebrow">
            <span>
              {dayLabel} · from {from}
            </span>
            {usingDemoData && <span className="chip chip-demo">DEMO DATA</span>}
          </p>

          {heading ? (
            <h1 id="home-pick" className="home-pick" style={{ '--chars': longestWord, '--lines': heading.split(/\s+/).length } as CSSProperties}>
              {heading}
            </h1>
          ) : (
            <h1 id="home-pick" className={`home-pick${state.status === 'error' ? ' is-muted' : ''}`}>
              {state.status === 'error' ? 'NO CALL YET.' : <span className="home-skel home-skel-name" />}
            </h1>
          )}

          <div ref={windowRef} className="home-window" />

          {best && noneOpen && state.status === 'ready' ? (
            state.data.noCallCause === 'weather' ? (
              // A weather outage, not a closed field: never "not yet", never blamed on the lifts.
              <NoneOpen verdict="The weather forecast isn't loading." line={state.data.comparison} />
            ) : (
              <NoneOpen
                verdict={state.data.noneOpen ? 'Nothing in reach is open today.' : 'Nothing in reach is confirmed open today.'}
                line={state.data.comparison.replace(/^Nothing in reach is confirmed open today\.\s*/, '')}
              />
            )
          ) : best ? (
            <PickCall plan={best} />
          ) : null}

          {/* The button sticks within this box, so it can cover the reasons but never the verdict or a warning above it. */}
          <div className="home-rest">
            {best && !noneOpen && (
              <>
                <PickReasons plan={best} />
                {liveCheck && state.status === 'ready' && (
                  <LiveTrafficCheck key={state.data.generatedAt} recommendation={state.data} apiBaseUrl={environment.trafficApiBaseUrl} />
                )}
              </>
            )}
            {loading && !best && (
              <>
                <div className="home-call">
                  <p className="home-verdict">
                    <span className="home-skel home-skel-verdict" />
                  </p>
                </div>
                <ul className="home-reasons" aria-hidden="true">
                  {['Snow', 'Lifts', 'Drive'].map((key) => (
                    <li key={key}>
                      <span className="home-reason-key">{key}</span>
                      <span className="home-skel home-skel-reason" />
                    </li>
                  ))}
                </ul>
                <p className="visually-hidden" role="status">
                  Checking the mountain, the snow and the roads
                </p>
              </>
            )}

            {state.status === 'error' && (
              <p className="home-error" role="alert">
                {state.message}{' '}
                <button type="button" className="home-error-retry" onClick={state.reload}>
                  Try again
                </button>
              </p>
            )}

            {weatherOut ? (
              <button type="button" className="home-cta" onClick={state.reload} aria-label="Ask for the weather forecast again">
                <span>TRY AGAIN</span>
              </button>
            ) : (
              <button
                type="button"
                className="home-cta"
                disabled={!best}
                onClick={() => (noneOpen ? onBrowse() : best && onOpenMountain(best.mountain.id))}
                aria-label={
                  noneOpen
                    ? 'See every mountain, its lift report and when it opens'
                    : best
                      ? `See why ${best.mountain.shortName}: the full day plan`
                      : 'See why (waiting on the call)'
                }
              >
                <span>{noneOpen ? 'SEE OPENING DAYS' : 'SEE WHY'}</span>
                <span className="home-cta-go" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="22" height="22">
                    <path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              </button>
            )}

            {usingDemoData ? (
              <p className="home-note">
                <strong>DEMO DATA:</strong> No live weather, traffic or lift feeds are connected. Every number in
                the app is simulated, and labelled as such.
              </p>
            ) : remoteProxy ? (
              <p className="home-note">
                First traffic check in a while? It can take up to 15 seconds to wake up. That's normal, not a
                bug. Give it a moment or check again if it says unavailable.
              </p>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}

/** The winner under its mountain: verdict, score and anything to watch out for. */
function PickCall({ plan }: { plan: SkiDayPlan }) {
  const offSeason = plan.offSeasonMessage;
  return (
    <>
      <div className="home-call">
        <p className={`home-verdict${offSeason ? ' is-offseason' : ''}`}>{offSeason ? offSeason.line : plan.verdict}</p>
        {!offSeason && !plan.noCall && <ScoreDial score={plan.score.score} size="lg" label={`${plan.mountain.name} day score`} />}
      </div>
      {!offSeason && <RiskNotice risks={plan.score.risks} className="home-risks" />}
      {offSeason && <p className="home-offseason">{offSeason.detail}</p>}
    </>
  );
}

/** The three facts a skier asks for first. */
function PickReasons({ plan }: { plan: SkiDayPlan }) {
  if (plan.offSeasonMessage) return null;
  return (
    <>
      <ul className="home-reasons" aria-label="Why">
        <li>
          <span className="home-reason-key">Snow</span>
          <span className="home-reason-val">
            {snowLine(plan)}
            {plan.freshSnowIn != null && plan.freshSnowIn > 0 && <span className="srctag">Model</span>}
          </span>
        </li>
        <li>
          <span className="home-reason-key">Lifts</span>
          <span className="home-reason-val">{liftsLine(plan)}</span>
        </li>
        <li>
          <span className="home-reason-key">Drive</span>
          <span className="home-reason-val numeral">
            {driveLine(plan)}
            {isEstimatedDrive(plan) && <EstimateTag />}
          </span>
        </li>
      </ul>
      {usesGoogleRouting(plan) && <GoogleMapsAttribution className="home-gmaps" />}
    </>
  );
}

/** Nothing in reach can be called: closed, not open yet, or the weather forecast is missing. Says which. */
function NoneOpen({ verdict, line }: { verdict: string; line: string }) {
  return (
    <>
      <div className="home-call">
        <p className="home-verdict is-offseason">{verdict}</p>
      </div>
      <p className="home-offseason">{line}</p>
    </>
  );
}

function snowLine(plan: SkiDayPlan): string {
  if (plan.freshSnowIn == null) return 'Weather feed down';
  if (plan.freshSnowIn > 0) return `${plan.freshSnowIn.toFixed(plan.freshSnowIn < 10 ? 1 : 0)}" overnight`;
  return SNOW_STATE_LABEL[plan.snowState];
}

function liftsLine(plan: SkiDayPlan): string {
  const ops = plan.operations;
  if (!ops) return 'Lift report silent';
  if (ops.trailsOpen != null && ops.trailsTotal) {
    return `${ops.liftsExpectedOpen} of ${ops.liftsTotal} lifts · ${ops.trailsOpen} of ${ops.trailsTotal} runs open`;
  }
  // Without a run count the source only knows lifts; its "terrain" share is the lift share, so don't call it terrain.
  return `${ops.liftsExpectedOpen} of ${ops.liftsTotal} lifts spinning`;
}

function driveLine(plan: SkiDayPlan): string {
  if (!plan.departure) return shortTimingLabel(plan);
  const drive = `Leave ${formatClock(plan.departure.departure)} · ${formatDuration(plan.departure.driveMinutes)}`;
  return plan.routeLabel ? `${drive} via ${plan.routeLabel}` : drive;
}
