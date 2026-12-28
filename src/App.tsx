import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_PREFERENCES } from '@/config/weights';
import { resolveEnvironment } from '@/config/env';
import { MOUNTAINS, findMountain } from '@/data/mountains';
import type { DateKey } from '@/domain/dates';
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
import { LocationSheet } from '@/ui/components/LocationSheet';
import { RideSheet } from '@/ui/components/RideSheet';
import { useClock } from '@/ui/hooks/useClock';
import { HomeContext } from '@/ui/hooks/useHome';
import { useOrigin } from '@/ui/hooks/useOrigin';
import { usePreferences } from '@/ui/hooks/usePreferences';
import { useAsync } from '@/ui/hooks/useRecommendation';
import { type Route, type Screen, isSheet, useScreen } from '@/ui/hooks/useScreen';
import { HomeScreen } from '@/ui/screens/HomeScreen';
import { HOME_VIEW, type HomeView, homeViewFor } from '@/ui/screens/homeView';
import { LaterScreen } from '@/ui/screens/LaterScreen';
import { MountainScreen } from '@/ui/screens/MountainScreen';
import { ProfileScreen } from '@/ui/screens/ProfileScreen';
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
 * where the snow fell, is falling or is coming. Your location and your ride
 * open over it as sheets; a mountain's day, a mountain's profile and the range planner open
 * from it as screens. One `recommend()` call, owned here, feeds the page and
 * every mountain, so a mountain never has two different days depending on the
 * door you came in. Each is a real history entry (`#/location`,
 * `#/setup`, `#/mountain/vail`, `#/profile/vail`), so the phone's Back gesture retraces
 * the flow instead of leaving the app.
 */
export interface AppProps {
  /** Injectable so tests (and, later, a live bundle) can supply their own providers. */
  registry?: ProviderRegistry;
}

const HOME: Route = { screen: 'home', mountainId: null };

export default function App({ registry: injected }: AppProps = {}) {
  const registry = useMemo(() => injected ?? createProviderRegistry(), [injected]);
  const clock = useClock();
  const [route, navigate] = useScreen();
  const [origin, saveOrigin] = useOrigin();
  const [settings, updateSettings, resetSettings] = usePreferences();
  const [chosenDate, setChosenDate] = useState<DateKey>(clock.today);
  // Where a mountain screen was opened from, so its back arrow returns there.
  const returnToRef = useRef<Route>(HOME);
  // Where a profile was opened from, likewise.
  const profileReturnRef = useRef<Route>(HOME);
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

  // A day chosen yesterday and left in the tab is today's problem now.
  const date = chosenDate < clock.today ? clock.today : chosenDate;
  const isToday = date === clock.today;

  // While a sheet is open its sliders move freely; the ranking follows once, when it closes.
  const [ranking, setRanking] = useState({ origin, preferences });
  if (!isSheet(route.screen) && (ranking.origin !== origin || ranking.preferences !== preferences)) {
    setRanking({ origin, preferences });
  }

  // Asked for by the first screen that needs them, then kept: a profile or the
  // range planner opened from a link costs no ranking, and coming back to the
  // page never waits for one it already had.
  const wants = route.screen === 'home' || isSheet(route.screen) || route.screen === 'mountain';
  const [started, setStarted] = useState(wants);
  if (wants && !started) setStarted(true);

  // No starting point, no ranking: a day is planned around the drive.
  const start = ranking.origin;
  const plans = useAsync(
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

  const goBackTo = (target: Route) => navigate(target.screen, target.mountainId);

  // A mountain's profile and its day plan link to each other. When the one
  // being opened is exactly where the current screen came from, go back to it
  // instead of stacking a new entry — otherwise the two back arrows would
  // bounce between each other forever.
  const openMountain = (from: Screen) => (mountainId: string) => {
    const cameFrom = profileReturnRef.current;
    if (from === 'profile' && cameFrom.screen === 'mountain' && cameFrom.mountainId === mountainId) {
      goBackTo(cameFrom);
      return;
    }
    // Only the ranked list is about the chosen day. The snow and a profile are about today, and so is the call they lead to.
    if (from === 'profile' || view.sort !== 'best') setChosenDate(clock.today);
    returnToRef.current = { screen: from, mountainId: route.mountainId };
    navigate('mountain', mountainId);
  };

  const openProfile = (from: Screen) => (mountainId: string) => {
    const cameFrom = returnToRef.current;
    if (from === 'mountain' && cameFrom.screen === 'profile' && cameFrom.mountainId === mountainId) {
      goBackTo(cameFrom);
      return;
    }
    profileReturnRef.current = { screen: from, mountainId: route.mountainId };
    navigate('profile', mountainId);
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
        if (!start) {
          return (
            <StartScreen
              title={findMountain(route.mountainId ?? '')?.shortName ?? 'YOUR DAY'}
              why="When to leave, the drive and when to head home are all timed from there."
              onChange={setOrigin}
              onBack={() => goBackTo(returnToRef.current)}
            />
          );
        }
        return (
          <MountainScreen
            mountainId={route.mountainId ?? ''}
            state={plans}
            clock={clock}
            date={date}
            settings={settings}
            onBack={() => goBackTo(returnToRef.current)}
            onSelectMountain={(mountainId) => navigate('mountain', mountainId)}
            onOpenProfile={openProfile('mountain')}
          />
        );
      case 'profile':
        return (
          <ProfileScreen
            mountainId={route.mountainId ?? ''}
            registry={registry}
            clock={clock}
            origin={origin}
            onOriginChange={setOrigin}
            onBack={() => goBackTo(profileReturnRef.current)}
            onSeeCall={openMountain('profile')}
          />
        );
      case 'later':
        if (!origin) {
          return (
            <StartScreen
              title="LATER"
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
              onOpenMountain={openMountain('home')}
              onOpenProfile={openProfile('home')}
            />
            {route.screen === 'setup' && (
              <RideSheet
                settings={settings}
                onSettingsChange={updateSettings}
                onSettingsReset={resetSettings}
                onClose={closeSheet}
                onCompareRange={() => navigate('later')}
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
