import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_PREFERENCES } from '@/config/weights';
import { resolveEnvironment } from '@/config/env';
import { MOUNTAINS } from '@/data/mountains';
import { addDays, type DateKey } from '@/domain/dates';
import type { Origin } from '@/domain/mountain';
import { at } from '@/domain/time';
import { makeContext } from '@/engine/inputs';
import { recommend } from '@/engine/plan';
import { type ListSnow, loadSnowOutlooks } from '@/engine/snowOutlook';
import { loadStationReadings } from '@/engine/snowReport';
import { takeRetryDelay } from '@/lib/http';
import { warmUpTrafficService } from '@/lib/warmup';
import { createProviderRegistry } from '@/providers';
import type { ProviderRegistry } from '@/providers/types';
import { DaysSheet } from '@/ui/components/DaysSheet';
import { LocationSheet } from '@/ui/components/LocationSheet';
import { RideSheet } from '@/ui/components/RideSheet';
import { useClock } from '@/ui/hooks/useClock';
import { HomeContext } from '@/ui/hooks/useHome';
import { useOrigin } from '@/ui/hooks/useOrigin';
import { usePreferences } from '@/ui/hooks/usePreferences';
import { useAsync } from '@/ui/hooks/useRecommendation';
import { isSheet, useScreen } from '@/ui/hooks/useScreen';
import { HomeScreen } from '@/ui/screens/HomeScreen';
import type { DayRange } from '@/ui/screens/dayRanges';
import { HOME_VIEW, type HomeView, homeViewFor } from '@/ui/screens/homeView';
import { LaterScreen } from '@/ui/screens/LaterScreen';
import { LeaveScreen } from '@/ui/screens/LeaveScreen';
import { MountainScreen } from '@/ui/screens/MountainScreen';
import { StartScreen } from '@/ui/screens/StartScreen';

/** An answer older than this is asked for again when the app comes back to the front. */
const STALE_MS = 15 * 60 * 1000;
/** Refused feeds are asked for again this many times, then left missing. */
const MAX_RETRIES = 3;

/**
 * POW NOW.
 *
 * The provider registry is created once and injected downward: the screens
 * know they are talking to *a* weather/traffic/mountain provider, never which
 * one. Swapping the demo bundle for live integrations happens on this line and
 * nowhere else.
 *
 * One page holds every mountain, sorted by the best day for the rider or by
 * where the snow fell, is falling or is coming. Your location, your ride and
 * any other day open over it as sheets; a mountain's page and several days
 * compared open from it as screens. One `recommend()` call, owned here, feeds the page and
 * every mountain, so a mountain never has two different days depending on the
 * door you came in. Each is a real history entry (`#/location`,
 * `#/setup`, `#/mountain/vail`), so the phone's Back gesture retraces
 * the flow instead of leaving the app.
 */
export interface AppProps {
  /** Injectable so tests (and, later, a live bundle) can supply their own providers. */
  registry?: ProviderRegistry;
}

export default function App({ registry: injected }: AppProps = {}) {
  const registry = useMemo(() => injected ?? createProviderRegistry(), [injected]);
  const clock = useClock();
  const [route, navigate] = useScreen();
  const [origin, saveOrigin] = useOrigin();
  const [settings, updateSettings, resetSettings] = usePreferences();
  const [chosenDate, setChosenDate] = useState<DateKey | null>(null);
  const [range, setRange] = useState<DayRange['key']>('week');
  // Held here, not on the page, so coming back from a mountain finds the sort and search as they were.
  const [view, setView] = useState<HomeView>(() => homeViewFor(window.location.hash, origin !== null));
  const changeView = useCallback((patch: Partial<HomeView>) => setView((current) => ({ ...current, ...patch })), []);

  const setOrigin = (next: Origin) => {
    saveOrigin(next);
    // Saying where you start, on the page, is asking for the ranking.
    if (!origin && (route.screen === 'home' || isSheet(route.screen))) changeView(HOME_VIEW);
  };

  // A separately hosted proxy on a free tier can be asleep; give its cold
  // start a head start against the user's dwell time on the way to a ranking. A
  // same-origin proxy (serverless functions beside this page) wakes in
  // milliseconds and needs no ping. See lib/warmup.ts.
  useEffect(() => {
    const environment = resolveEnvironment();
    if (environment.proxyConfigured && environment.trafficApiBaseUrl) {
      warmUpTrafficService(environment.trafficApiBaseUrl);
    }
  }, []);

  const preferences = useMemo(
    () => ({ ...DEFAULT_PREFERENCES, ...settings, ...(origin && { originId: origin.id }) }),
    [origin, settings],
  );

  // While a sheet is open its sliders move freely; the ranking follows once, when it closes.
  const [ranking, setRanking] = useState({ origin, preferences });
  if (!isSheet(route.screen) && (ranking.origin !== origin || ranking.preferences !== preferences)) {
    setRanking({ origin, preferences });
  }

  // Opened too late to ski, the page is about tomorrow, until the rider picks
  // a day. Remembered with the ranking that found it out: a nearer start or a
  // different ride is worth asking about today again.
  const [over, setOver] = useState<{ today: DateKey; ranking: typeof ranking } | null>(null);
  const todayIsOver = over !== null && over.today === clock.today && over.ranking === ranking;
  // A day chosen yesterday and left in the tab is no longer a choice.
  const picked = chosenDate !== null && chosenDate >= clock.today ? chosenDate : null;
  const date = picked ?? (todayIsOver ? addDays(clock.today, 1) : clock.today);
  const isToday = date === clock.today;

  // Asked for by the first screen that needs them, then kept: comparing days,
  // or a mountain before anyone has said where they start, costs no ranking,
  // and coming back to the page never waits for one it already had.
  const wants = route.screen === 'home' || isSheet(route.screen) || (route.screen === 'mountain' && origin !== null);
  const [started, setStarted] = useState(wants);
  if (wants && !started) setStarted(true);

  // No starting point, no ranking: a day is planned around the drive.
  const start = ranking.origin;
  const answer = useAsync(
    async () => {
      if (!start) throw new Error('No starting point yet.');
      return recommend(registry, {
        mountains: MOUNTAINS,
        origin: start,
        date,
        today: clock.today,
        // A future day is planned from a normal morning, not from whatever
        // minute it happens to be right now.
        now: isToday ? clock.now : at(6, 0),
        preferences: ranking.preferences,
      });
    },
    // `clock.now` is read inside but deliberately not a dependency: the
    // ranking must not re-run every minute the page is open.
    [start?.id, start?.coordinates.lat, start?.coordinates.lon, date, clock.today, ranking.preferences],
    { enabled: started && start !== null },
  );

  // The answer to another day is not an answer to this one.
  const plans = answer.status === 'ready' && answer.data.date !== date ? { ...answer, status: 'loading' as const } : answer;
  if (plans.status === 'ready' && plans.data.cannotMake === 'too-late' && isToday && picked === null && !todayIsOver) {
    setOver({ today: clock.today, ranking });
  }

  // Every mountain's last day and next five of snow, and every station's own
  // reading: one batched request each in live mode, independent of the
  // starting point, so they cover mountains the ranking leaves out as too far.
  const outlooks = useAsync(
    () => loadSnowOutlooks(registry, MOUNTAINS, makeContext(clock.today, clock.today, clock.now)),
    [registry, clock.today],
    { enabled: started },
  );
  const stations = useAsync(
    () => loadStationReadings(registry, MOUNTAINS, makeContext(clock.today, clock.today, clock.now)),
    [registry, clock.today],
    { enabled: started },
  );
  const snow = useMemo((): ListSnow => {
    if (outlooks.status === 'ready') return { status: 'ready', byId: outlooks.data };
    return outlooks.status === 'error' ? { status: 'error' } : { status: 'loading' };
  }, [outlooks]);

  const { refresh: refreshPlans } = plans;
  const { refresh: refreshOutlooks } = outlooks;
  const { refresh: refreshStations } = stations;
  const refreshAll = useCallback(() => {
    refreshPlans();
    refreshOutlooks();
    refreshStations();
  }, [refreshPlans, refreshOutlooks, refreshStations]);

  // A feed that said "too many requests, come back in 15 seconds" is asked
  // again then, behind the answer already on screen. Without this one refused
  // request reads as "No lift report" until the next visit.
  const ranked = plans.status === 'ready' ? plans.data : null;
  const retriesRef = useRef(0);
  useEffect(() => {
    if (!ranked) return;
    const delay = takeRetryDelay();
    if (delay === null || retriesRef.current >= MAX_RETRIES) return;
    retriesRef.current += 1;
    const id = window.setTimeout(refreshAll, delay);
    return () => window.clearTimeout(id);
  }, [ranked, refreshAll]);

  // The page can sit open in a pocket for hours: brought back, it catches up.
  useEffect(() => {
    if (!ranked) return;
    const answeredAt = Date.now();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - answeredAt > STALE_MS) refreshAll();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [ranked, refreshAll]);

  const openMountain = (mountainId: string) => {
    // Only the ranked list is about the chosen day. The snow is about now, and so is the call it leads to.
    if (view.sort !== 'best') setChosenDate(null);
    navigate('mountain', mountainId);
  };

  const goHome = () => {
    if (route.screen === 'home') window.scrollTo(0, 0);
    navigate('home');
  };
  const closeSheet = useCallback(() => navigate('home'), [navigate]);

  return <HomeContext.Provider value={goHome}>{renderScreen()}</HomeContext.Provider>;

  function renderScreen() {
    switch (route.screen) {
      case 'mountain':
        return (
          <MountainScreen
            mountainId={route.mountainId ?? ''}
            registry={registry}
            state={plans}
            clock={clock}
            date={date}
            settings={settings}
            origin={start}
            onOriginChange={setOrigin}
            onBack={() => navigate('home')}
            onSelectMountain={(mountainId) => navigate('mountain', mountainId)}
            onSeeRanking={() => {
              changeView(HOME_VIEW);
              navigate('home');
            }}
            onSeeTomorrow={() => setChosenDate(addDays(clock.today, 1))}
          />
        );
      case 'leave':
        return (
          <LeaveScreen
            mountainId={route.mountainId}
            registry={registry}
            clock={clock}
            origin={origin}
            onOriginChange={setOrigin}
            onPickMountain={(mountainId) => navigate('leave', mountainId)}
            onBack={() => navigate('home')}
          />
        );
      case 'later':
        if (!origin) {
          return (
            <StartScreen
              title="COMPARE DAYS"
              why="Each day is ranked by the mountains you can reach from there."
              onChange={setOrigin}
              onBack={() => navigate('home')}
            />
          );
        }
        return (
          <LaterScreen
            registry={registry}
            clock={clock}
            origin={origin}
            preferences={preferences}
            range={range}
            onRangeChange={setRange}
            onOpenDay={(day) => {
              setChosenDate(day);
              changeView(HOME_VIEW);
              navigate('home');
            }}
            onBack={() => navigate('home')}
          />
        );
      default:
        return (
          <>
            <HomeScreen
              registry={registry}
              clock={clock}
              view={view}
              onViewChange={changeView}
              plans={plans}
              snow={snow}
              stations={stations}
              origin={ranking.origin}
              onOriginChange={setOrigin}
              settings={settings}
              preferences={ranking.preferences}
              date={date}
              onDateChange={setChosenDate}
              onEditRide={() => navigate('setup')}
              onEditLocation={() => navigate('location')}
              sheetOpen={isSheet(route.screen)}
              onOtherDay={() => navigate('days')}
              todayIsOver={todayIsOver && picked === null}
              onOpenMountain={openMountain}
              onAtMountain={() => navigate('leave')}
            />
            {route.screen === 'setup' && (
              <RideSheet
                settings={settings}
                onSettingsChange={updateSettings}
                onSettingsReset={resetSettings}
                onClose={closeSheet}
              />
            )}
            {route.screen === 'days' && (
              <DaysSheet
                today={clock.today}
                date={date}
                onPickDate={(day) => {
                  setChosenDate(day);
                  closeSheet();
                }}
                onCompare={(days) => {
                  setRange(days);
                  navigate('later');
                }}
                onClose={closeSheet}
              />
            )}
            {route.screen === 'location' && (
              <LocationSheet
                origin={origin}
                onChange={(next) => {
                  setOrigin(next);
                  closeSheet();
                }}
                onClose={closeSheet}
              />
            )}
          </>
        );
    }
  }
}
