import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_PREFERENCES } from '@/config/weights';
import { resolveEnvironment } from '@/config/env';
import { MOUNTAINS } from '@/data/mountains';
import { liftsOpenLabel, type OperationsReport, runsOpenLabel } from '@/domain/conditions';
import type { DateKey } from '@/domain/dates';
import { at } from '@/domain/time';
import { makeContext } from '@/engine/inputs';
import { recommend } from '@/engine/plan';
import { loadSnowOutlooks } from '@/engine/snowOutlook';
import { warmUpTrafficService } from '@/lib/warmup';
import { createProviderRegistry } from '@/providers';
import type { ProviderRegistry } from '@/providers/types';
import { useClock } from '@/ui/hooks/useClock';
import { HomeContext } from '@/ui/hooks/useHome';
import { useOrigin } from '@/ui/hooks/useOrigin';
import { usePreferences } from '@/ui/hooks/usePreferences';
import { useAsync } from '@/ui/hooks/useRecommendation';
import { type Route, type Screen, useScreen } from '@/ui/hooks/useScreen';
import { BottomNav, type Tab } from '@/ui/components/BottomNav';
import { HomeScreen } from '@/ui/screens/HomeScreen';
import { LaterScreen } from '@/ui/screens/LaterScreen';
import type { ListScore, ListScores, ListSnow } from '@/ui/components/MountainList';
import { ListScreen } from '@/ui/screens/ListScreen';
import { MountainScreen } from '@/ui/screens/MountainScreen';
import { PicksScreen } from '@/ui/screens/PicksScreen';
import { ProfileScreen } from '@/ui/screens/ProfileScreen';
import { SetupScreen } from '@/ui/screens/SetupScreen';
import { SnowScreen } from '@/ui/screens/SnowScreen';

/**
 * POW NOW.
 *
 * The provider registry is created once and injected downward: the screens
 * know they are talking to *a* weather/traffic/mountain provider, never which
 * one. Swapping the demo bundle for live integrations happens on this line and
 * nowhere else.
 *
 * Four destinations, always in the bottom nav:
 *  - Today (where the app opens): the engine's pick for today, why, and what
 *    could ruin the day. Always today, whatever day Plan is set to.
 *  - Snow: where it fell, where it's falling, where it's coming.
 *  - Plan: Your ride, then every mountain ranked for the day you pick.
 *  - Mountains: the directory and each mountain's profile.
 * A mountain's day plan opens inside whichever tab you came from. One
 * `recommend()` call, owned here, feeds Today, the ranked picks and every
 * mountain screen, so a mountain never has two different days depending on
 * the door you came in. Each screen is a real history entry (`#/snow`,
 * `#/setup`, `#/picks`, `#/mountain/vail`, `#/profile/vail`, `#/list`), so
 * the phone's Back gesture retraces the flow instead of leaving the app.
 */
export interface AppProps {
  /** Injectable so tests (and, later, a live bundle) can supply their own providers. */
  registry?: ProviderRegistry;
}

/** The screens that are a tab's own; a mountain's day and profile belong to whichever tab opened them. */
const TAB_OF: Partial<Record<Screen, Tab>> = {
  today: 'today',
  snow: 'snow',
  setup: 'plan',
  picks: 'plan',
  later: 'plan',
  list: 'mountains',
};

/** "12 of 24 lifts · 40 of 147 runs open", or just lifts when that's all the report counts; nothing without a report. */
function openLine(ops: OperationsReport | null): string | null {
  if (!ops) return null;
  const runs = runsOpenLabel(ops);
  return runs ? `${liftsOpenLabel(ops)} · ${runs} open` : `${liftsOpenLabel(ops)} open`;
}

const TAB_ROOTS: Record<Tab, Route> = {
  today: { screen: 'today', mountainId: null },
  snow: { screen: 'snow', mountainId: null },
  plan: { screen: 'setup', mountainId: null },
  mountains: { screen: 'list', mountainId: null },
};

export default function App({ registry: injected }: AppProps = {}) {
  const registry = useMemo(() => injected ?? createProviderRegistry(), [injected]);
  const clock = useClock();
  const [route, navigate] = useScreen();
  const [origin, setOrigin] = useOrigin(DEFAULT_PREFERENCES.originId);
  const [settings, updateSettings, resetSettings] = usePreferences();
  const [chosenDate, setChosenDate] = useState<DateKey>(clock.today);
  // Where a mountain screen was opened from, so its back arrow returns there.
  const returnToRef = useRef<Route>({ screen: 'picks', mountainId: null });
  // Where a profile was opened from, likewise.
  const profileReturnRef = useRef<Route>({ screen: 'list', mountainId: null });
  // The tab a screen belongs to. A mountain's day or profile has none of its
  // own: it stays in the tab that opened it.
  const [lastTab, setLastTab] = useState<Tab>(() => TAB_OF[route.screen] ?? (route.screen === 'profile' ? 'mountains' : 'today'));
  const tab = TAB_OF[route.screen] ?? lastTab;
  // Where each tab was left, so switching back returns there (its own screens only).
  const lastRouteByTab = useRef<Record<Tab, Route>>({ ...TAB_ROOTS });
  useEffect(() => {
    const own = TAB_OF[route.screen];
    if (!own) return;
    setLastTab(own);
    lastRouteByTab.current[own] = route;
  }, [route]);

  // A separately hosted proxy on a free tier can be asleep; give its cold
  // start a head start against the user's dwell time on the home screen. A
  // same-origin proxy (serverless functions beside this page) wakes in
  // milliseconds and needs no ping. See lib/warmup.ts.
  useEffect(() => {
    const environment = resolveEnvironment();
    if (environment.proxyConfigured && environment.trafficApiBaseUrl) {
      warmUpTrafficService(environment.trafficApiBaseUrl);
    }
  }, []);

  const preferences = useMemo(
    () => ({ ...DEFAULT_PREFERENCES, ...settings, originId: origin.id }),
    [origin.id, settings],
  );

  // A day chosen yesterday and left in the tab is today's problem now.
  const date = chosenDate < clock.today ? clock.today : chosenDate;
  // Plan owns the day. Everywhere else (Today, Snow, Mountains) is today.
  const planDate = tab === 'plan' ? date : clock.today;
  const isToday = planDate === clock.today;

  // Home leads with the answer, so it runs the same call the picks, the
  // mountain screens and the list's scores read — tapping SEE WHY or All
  // mountains costs no second ranking.
  const wantsPlans =
    route.screen === 'today' || route.screen === 'picks' || route.screen === 'mountain' || route.screen === 'list';
  const plans = useAsync(
    () =>
      recommend(registry, {
        mountains: MOUNTAINS,
        origin,
        date: planDate,
        today: clock.today,
        // A future day is planned from a normal morning, not from whatever
        // minute it happens to be right now.
        now: isToday ? clock.now : at(6, 0),
        preferences,
      }),
    // `clock.now` is read inside but deliberately not a dependency: the
    // ranking must not re-run every minute the tab is open.
    [origin.id, origin.coordinates.lat, origin.coordinates.lon, planDate, clock.today, preferences],
    // The home skeleton is already the waiting state; the "checking the
    // roads…" sequence only earns its floor on the picks screen.
    { enabled: wantsPlans, minimumMs: route.screen === 'today' || route.screen === 'list' ? 0 : 1900 },
  );

  // Every mountain's next five days of snow, for the list and the map sheet.
  // One batched forecast request in live mode, independent of the starting
  // point, so it covers mountains the ranking leaves out as too far.
  const wantsSnow = route.screen === 'list' || route.screen === 'snow';
  const outlooks = useAsync(
    () => loadSnowOutlooks(registry, MOUNTAINS, makeContext(clock.today, clock.today, clock.now)),
    [registry, clock.today],
    { enabled: wantsSnow },
  );
  const snow = useMemo((): ListSnow => {
    if (outlooks.status === 'ready') return { status: 'ready', byId: outlooks.data };
    return outlooks.status === 'error' ? { status: 'error' } : { status: 'loading' };
  }, [outlooks]);

  // The list shows each mountain's score from that same ranking.
  const listScores = useMemo((): ListScores => {
    if (plans.status === 'ready') {
      const byId: Record<string, ListScore> = {};
      for (const plan of plans.data.all) {
        byId[plan.mountain.id] = { score: plan.score.score, offSeason: Boolean(plan.offSeasonMessage), open: openLine(plan.operations) };
      }
      return { status: 'ready', byId, originName: origin.shortName };
    }
    return plans.status === 'error' ? { status: 'error' } : { status: 'loading' };
  }, [plans, origin.shortName]);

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

  // Tapping the tab you're on goes to its first screen; another tab returns to where you left it.
  const selectTab = (next: Tab) => {
    const target = next === tab ? TAB_ROOTS[next] : lastRouteByTab.current[next];
    navigate(target.screen, target.mountainId);
  };

  return (
    <HomeContext.Provider value={() => navigate('today')}>
      {renderScreen()}
      <BottomNav active={tab} onSelect={selectTab} />
    </HomeContext.Provider>
  );

  function renderScreen() {
    switch (route.screen) {
      case 'setup':
        return (
          <SetupScreen
            clock={clock}
            origin={origin}
            onOriginChange={setOrigin}
            settings={settings}
            onSettingsChange={updateSettings}
            onSettingsReset={resetSettings}
            date={date}
            onDateChange={setChosenDate}
            onShow={() => navigate('picks')}
            onCompareRange={() => navigate('later')}
          />
        );
      case 'picks':
        return (
          <PicksScreen
            state={plans}
            clock={clock}
            date={planDate}
            settings={settings}
            onBack={() => navigate('setup')}
            onEdit={() => navigate('setup')}
            onOpenMountain={openMountain('picks')}
          />
        );
      case 'mountain':
        return (
          <MountainScreen
            mountainId={route.mountainId ?? ''}
            state={plans}
            clock={clock}
            date={planDate}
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
            onBack={() => goBackTo(profileReturnRef.current)}
            onSeeCall={openMountain('profile')}
          />
        );
      case 'snow':
        return (
          <SnowScreen
            registry={registry}
            snow={snow}
            clock={clock}
            origin={origin}
            onOriginChange={setOrigin}
            preferences={preferences}
            onOpenMountain={openMountain('snow')}
            onOpenProfile={openProfile('snow')}
          />
        );
      case 'later':
        return (
          <LaterScreen
            registry={registry}
            clock={clock}
            origin={origin}
            preferences={preferences}
            onBack={() => navigate('setup')}
          />
        );
      case 'today':
        return (
          <HomeScreen
            state={plans}
            clock={clock}
            date={planDate}
            origin={origin}
            usingDemoData={registry.usingDemoData}
            onOpenMountain={openMountain('today')}
            onBrowse={() => navigate('list')}
          />
        );
      // 'list': the Mountains tab.
      default:
        return (
          <ListScreen
            myPasses={settings.passes ?? []}
            usingDemoData={registry.usingDemoData}
            scores={listScores}
            snow={snow}
            onOpenMountain={openProfile('list')}
          />
        );
    }
  }
}
