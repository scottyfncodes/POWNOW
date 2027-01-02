import { lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { resolveEnvironment } from '@/config/env';
import type { RiderPreferences } from '@/config/weights';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGIN_STATE_LABELS } from '@/data/origins';
import { addDays, type DateKey, dayInWords } from '@/domain/dates';
import { passCovering, passOn } from '@/data/passes';
import { type Mountain, type Origin, PASS_LABELS } from '@/domain/mountain';
import type { Recommendation } from '@/domain/plan';
import { mountainsInReach } from '@/engine/routing';
import type { ListSnow } from '@/engine/snowOutlook';
import { formatSnow, rankSnow, type SnowMode, type SnowRow, snowLevel, snowRow, type StationReadings } from '@/engine/snowReport';
import type { ProviderRegistry } from '@/providers/types';
import { outlookMoment } from '@/scene/conditions';
import { Byline } from '@/ui/components/Byline';
import { Caveats } from '@/ui/components/Caveats';
import { DayPicker } from '@/ui/components/DayPicker';
import { isEstimatedDrive } from '@/ui/components/DriveSource';
import { GoogleMapsAttribution, usesGoogleRouting } from '@/ui/components/GoogleMapsAttribution';
import { LiveTrafficCheck } from '@/ui/components/LiveTrafficCheck';
import { MountainCard } from '@/ui/components/MountainCard';
import { OtherPicks } from '@/ui/components/OtherPicks';
import type { SnowPin } from '@/ui/components/MountainMap';
import { RankedRow, SnowListRow, UnrankedRow } from '@/ui/components/MountainRows';
import { MountainScene } from '@/ui/components/MountainScene';
import { summarizeSettings } from '@/ui/components/RiderSettings';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import { SourcesSheet } from '@/ui/components/SourcesSheet';
import { StartAsk } from '@/ui/components/StartAsk';
import type { ClockState } from '@/ui/hooks/useClock';
import { useLiveTraffic } from '@/ui/hooks/useLiveTraffic';
import type { RiderSettings } from '@/ui/hooks/usePreferences';
import type { AsyncState } from '@/ui/hooks/useRecommendation';
import type { HomeSort, HomeView } from './homeView';
import { LoadingScreen } from './LoadingScreen';
import { MapUnavailable } from './MapUnavailable';

/** The map brings a map library with it: it is fetched when somebody asks for the map. */
const MapScreen = lazy(() => import('./MapScreen').then((module) => ({ default: module.MapScreen })).catch(() => ({ default: MapUnavailable })));

export interface HomeScreenProps {
  registry: ProviderRegistry;
  clock: ClockState;
  view: HomeView;
  onViewChange: (patch: Partial<HomeView>) => void;
  /** The ranked day, the same answer every mountain's own screen shows. */
  plans: AsyncState<Recommendation> & { reload: () => void };
  /** Every mountain's snow outlook. */
  snow: ListSnow;
  stations: AsyncState<StationReadings>;
  /** `null` until the rider has said where they start. */
  origin: Origin | null;
  onOriginChange: (origin: Origin) => void;
  settings: RiderSettings;
  preferences: RiderPreferences;
  date: DateKey;
  onDateChange: (date: DateKey) => void;
  onEditRide: () => void;
  onEditLocation: () => void;
  onOtherDay: () => void;
  /** A sheet is open over the page. */
  sheetOpen: boolean;
  /** Set while the page has moved on to tomorrow by itself, because today is over. */
  todayIsOver: boolean;
  onOpenMountain: (mountainId: string) => void;
  /** Already up there, and wondering when to go home. */
  onAtMountain: () => void;
}

const SORTS: { sort: HomeSort; label: string }[] = [
  { sort: 'best', label: 'Best day' },
  { sort: 'fallen', label: 'Fallen' },
  { sort: 'falling', label: 'Falling' },
  { sort: 'coming', label: 'Coming' },
];

const EXPLAIN: Record<SnowMode, string> = {
  fallen: 'Last 24 hours. A nearby SNOTEL station where there is one (it reads low as new snow settles), the weather model elsewhere.',
  falling: "Snowing now, by the weather model's hour in progress. A model's estimate, not radar.",
  coming: "The next five days, by the weather model's forecast.",
};

const STATES = Object.keys(ORIGIN_STATE_LABELS).filter((state) => MOUNTAINS.some((mountain) => mountain.state === state));

const matches = (mountain: Mountain, needle: string): boolean =>
  [
    mountain.name,
    mountain.shortName,
    mountain.region,
    ORIGIN_STATE_LABELS[mountain.state] ?? mountain.state,
    ...mountain.passAffiliations.map((pass) => PASS_LABELS[pass]),
  ]
    .join(' ')
    .toLowerCase()
    .includes(needle);

/**
 * The whole app on one page: every mountain, once, sorted by the question
 * being asked. Best day ranks them around the rider and leads with the
 * winner; Fallen, Falling and Coming sort the same list by snow and lead with
 * the most. The controls sit in the same place whatever the sort, and a row
 * opens its mountain.
 */
export function HomeScreen(props: HomeScreenProps) {
  const { registry, clock, view, onViewChange, snow, stations, origin, onOriginChange, preferences, date, sheetOpen, onOpenMountain } = props;
  const [sourcesOpen, setSourcesOpen] = useState(false);
  // Closing a sheet puts the keyboard on the location button: the ranking, with its own Edit, is about to be replaced.
  const locationButtonRef = useRef<HTMLButtonElement | null>(null);
  const sheetWasOpenRef = useRef(sheetOpen);
  useEffect(() => {
    if (sheetWasOpenRef.current && !sheetOpen) locationButtonRef.current?.focus({ preventScroll: true });
    sheetWasOpenRef.current = sheetOpen;
  }, [sheetOpen]);
  const from = !origin || origin.id === 'gps' ? 'you' : origin.shortName;
  const near = useMemo(() => new Set((origin ? mountainsInReach(MOUNTAINS, origin) : []).map((mountain) => mountain.id)), [origin]);
  // Near means near somewhere: with no starting point yet, it is everywhere.
  const scope = !origin && view.scope === 'near' ? 'all' : view.scope;
  const needle = view.query.trim().toLowerCase();
  // A search looks everywhere: a name typed is a mountain wanted, wherever it is.
  const inView = (mountain: Mountain): boolean => {
    if (needle) return matches(mountain, needle);
    if (scope === 'near') return near.has(mountain.id);
    return scope === 'all' || mountain.state === scope;
  };

  const mode = view.sort === 'best' ? null : view.sort;
  const outlooks = snow.status === 'ready' ? snow.byId : null;
  const stationData = stations.status === 'ready' ? stations.data : null;
  const snowLoading = snow.status === 'loading' || (mode === 'fallen' && (stations.status === 'loading' || stations.status === 'idle'));
  const snowRows = useMemo(
    () => (mode ? rankSnow(MOUNTAINS.map((mountain) => snowRow(mode, mountain, outlooks, stationData))) : []),
    [mode, outlooks, stationData],
  );
  const snowPins = useMemo(() => {
    if (!mode || snowLoading) return undefined;
    return Object.fromEntries(
      snowRows.map((row): [string, SnowPin] => [
        row.mountain.id,
        { label: row.value === null ? null : formatSnow(mode, row.value), level: snowLevel(mode, row.value), value: row.value },
      ]),
    );
  }, [mode, snowLoading, snowRows]);

  const filters = (
    <div className="homefilters">
      {view.map ? (
        <span className="homefilters-all">All {MOUNTAINS.length} mountains</span>
      ) : (
        <>
          <input
            type="search"
            className="homefilters-search"
            aria-label="Search mountains by name, region, state or pass"
            placeholder="Name or pass"
            value={view.query}
            onChange={(event) => onViewChange({ query: event.target.value })}
          />
          <select
            className="homefilters-scope"
            aria-label="Which mountains"
            value={scope}
            onChange={(event) => onViewChange({ scope: event.target.value, query: '' })}
          >
            {origin && <option value="near">Near {from}</option>}
            <option value="all">All {MOUNTAINS.length}</option>
            {STATES.map((state) => (
              <option key={state} value={state}>
                {ORIGIN_STATE_LABELS[state]}
              </option>
            ))}
          </select>
        </>
      )}
      <button type="button" className="filterchip homefilters-view" onClick={() => onViewChange({ map: !view.map })}>
        {view.map ? 'List' : 'Map'}
      </button>
    </div>
  );

  const map = view.map && (
    <Suspense fallback={<p className="shell homelist-empty" role="status">Loading the map…</p>}>
      <MapScreen
        embedded
        snowPins={snowPins}
        registry={registry}
        snow={snow}
        clock={clock}
        date={mode ? clock.today : date}
        origin={origin}
        onOriginChange={onOriginChange}
        preferences={preferences}
        onOpenMountain={onOpenMountain}
      />
    </Suspense>
  );

  const nothingFound = (
    <p className="homelist-empty">
      No mountain matches that.{' '}
      <button type="button" className="linkbutton" onClick={() => onViewChange({ query: '' })}>
        Clear the search
      </button>
    </p>
  );

  const demo = registry.usingDemoData && (
    <p className="picks-demo">
      <span className="chip chip-demo">DEMO DATA</span>
      <span>Every number here is simulated.</span>
    </p>
  );

  return (
    <div className="screen homescreen" inert={sheetOpen}>
      <ScreenHeader
        right={
          <button ref={locationButtonRef} type="button" className={`homelocation${origin ? '' : ' is-unset'}`} onClick={props.onEditLocation} aria-haspopup="dialog">
            <PeakPin />
            {origin && <span className="visually-hidden">Your location: </span>}
            <span className="homelocation-name">{!origin ? 'Set location' : origin.id === 'gps' ? 'Current location' : origin.shortName}</span>
          </button>
        }
      />
      <div role="main" className="screen-body">
        <h1 className="visually-hidden">Every mountain, sorted for you</h1>
        <div className="shell homesort">
          <div className="segmented" role="group" aria-label="Sort mountains by">
            {SORTS.map(({ sort, label }) => (
              <button
                key={sort}
                type="button"
                className={`segmented-option${view.sort === sort ? ' is-active' : ''}`}
                aria-pressed={view.sort === sort}
                onClick={() => onViewChange({ sort })}
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="atmountain" onClick={props.onAtMountain}>
            I'm at the mountain
            <span className="atmountain-ask">When should I leave?</span>
          </button>
        </div>

        {mode ? (
          <SnowSection
            key="snow"
            mode={mode}
            rows={snowRows}
            inView={inView}
            scope={view.map ? 'all' : scope}
            searching={needle !== ''}
            from={from}
            near={near}
            loading={snowLoading}
            failed={snow.status === 'error'}
            clock={clock}
            demo={demo}
            filters={filters}
            map={map}
            empty={nothingFound}
            onOpen={onOpenMountain}
          />
        ) : !origin ? (
          <div className="shell homesection">
            <StartAsk
              why="We rank every mountain you can reach in a day by its snow, what's open, the drive and the crowds."
              onChange={onOriginChange}
            />
          </div>
        ) : (
          <BestSection key="best" {...props} origin={origin} inView={inView} near={near} demo={demo} filters={filters} map={map} empty={nothingFound} />
        )}
      </div>
      <footer className="shell homefoot">
        <button type="button" className="linkbutton" onClick={() => setSourcesOpen(true)} aria-haspopup="dialog">
          Sources
        </button>
        <Byline />
      </footer>
      {sourcesOpen && <SourcesSheet usingDemoData={registry.usingDemoData} onClose={() => setSourcesOpen(false)} />}
    </div>
  );
}

/** A map pin with a peak cut out of it. */
function PeakPin() {
  return (
    <svg className="homelocation-pin" viewBox="0 0 16 20" aria-hidden="true">
      <path fillRule="evenodd" d="M8 0a8 8 0 0 0-8 8c0 5.2 4.6 8.9 8 12 3.4-3.1 8-6.8 8-12a8 8 0 0 0-8-8Zm0 3.6 4.7 7.6H3.3Z" />
    </svg>
  );
}

interface SectionParts {
  inView: (mountain: Mountain) => boolean;
  /** The mountains within reach of the starting point. */
  near: Set<string>;
  demo: ReactNode;
  filters: ReactNode;
  /** The map, when it is showing; it takes the list's place. */
  map: ReactNode;
  empty: ReactNode;
}

/**
 * The rider's day. The winner is a card, with what could ruin it before why
 * it won; everything after it is a row. When nothing can be called (all
 * closed, no lift reports, or no forecast) the lead says that, and no
 * mountain claims to have won.
 */
function BestSection({ clock, plans, settings, date, onDateChange, onEditRide, onOtherDay, onOpenMountain, todayIsOver, view, inView, near, demo, filters, map, empty, origin }: Omit<HomeScreenProps, 'origin'> & { origin: Origin } & SectionParts) {
  const isToday = date === clock.today;
  const dayLabel = dayInWords(date, clock.today);
  const recommendation = plans.status === 'ready' ? plans.data : null;

  const days = <DayPicker today={clock.today} date={date} onChange={onDateChange} onOther={onOtherDay} />;
  const ride = (
    <button type="button" className="homeridelink" onClick={onEditRide} aria-haspopup="dialog">
      <span className="homeridelink-summary">{summarizeSettings(settings)}</span> <span className="homeridelink-edit">Edit</span>
    </button>
  );

  if (!recommendation) {
    return (
      <div className="shell homesection">
        {days}
        {plans.status === 'error' ? (
          <div className="homeerror" role="alert">
            <p className="picks-lead">We can't rank this one. {plans.message}</p>
            {ride}
            <button type="button" className="button picks-retry" onClick={plans.reload}>
              Try again
            </button>
          </div>
        ) : (
          <LoadingScreen label="Checking the mountain, the snow and the roads" />
        )}
      </div>
    );
  }

  const ranked = recommendation.all;
  const { cannotMake } = recommendation;
  const nothingToCall = recommendation.noneConfirmedOpen || cannotMake !== null;
  // Said before anything else, and only when the page isn't simply the ranking it was asked for.
  const { stayHome } = recommendation;
  const lead = nothingToCall ? recommendation.comparison : stayHome ? `Stay home ${dayLabel}.` : todayIsOver ? "Too late to ski today. Here's tomorrow." : null;
  const narrowedToPasses = settings.onlyMyPasses && settings.passes.length > 0 && ranked.every((plan) => plan.passCoverage !== null);
  // Live traffic is a rider's choice, offered only where a proxy with the key can answer it.
  const environment = resolveEnvironment();
  const liveCheck = useLiveTraffic() && isToday;

  // The winner has its card; in a plain ranking it isn't also a row. A search or a wider scope lists everything it covers.
  const searching = view.query.trim() !== '';
  const plain = view.scope === 'near' && !searching;
  const rows = ranked.map((plan, index) => ({ plan, rank: index + 1 })).filter(({ plan, rank }) => (plain ? rank > 1 || cannotMake !== null : inView(plan.mountain)));
  const inRanking = new Set(ranked.map((plan) => plan.mountain.id));
  const left = plain
    ? []
    : MOUNTAINS.filter((mountain) => !inRanking.has(mountain.id) && inView(mountain)).sort((a, b) => a.name.localeCompare(b.name));
  const whyLeft = (mountain: Mountain): string =>
    near.has(mountain.id) && passCovering(mountain, settings.passes, date) === null
      ? (passOn(mountain, settings.passes, date)?.note ?? 'Not on your pass')
      : `Too far from ${origin.id === 'gps' ? 'you' : origin.shortName} for the day`;

  return (
    <>
      <div className="shell homesection">
        {days}
        {ride}
        {lead && (
          <p className="picks-lead is-news" role="status">
            {lead}
          </p>
        )}
        {stayHome && <p className="picks-lead">{stayHome}</p>}
        {(cannotMake === 'too-late' || stayHome) && isToday && (
          <button type="button" className="button picks-retry" onClick={() => onDateChange(addDays(date, 1))}>
            See tomorrow
          </button>
        )}
        {cannotMake === 'too-far' && (
          <button type="button" className="button picks-retry" onClick={onEditRide}>
            Change how far you'll drive
          </button>
        )}
        {/* A forecast outage passes: the useful action is to ask again. */}
        {recommendation.noCallCause === 'weather' && (
          <button type="button" className="button picks-retry" onClick={plans.reload}>
            Try again
          </button>
        )}
        {demo}
        {!map && !cannotMake && (
          <ul className="homebest" aria-label="The best day">
            <MountainCard
              plan={recommendation.best}
              rank={1}
              leastBad={stayHome !== null}
              why={nothingToCall || stayHome ? undefined : recommendation.comparison}
              projected={!isToday}
              now={isToday ? clock.now : null}
              onOpen={() => onOpenMountain(recommendation.best.mountain.id)}
            />
            {liveCheck && (
              <li className="picks-live">
                <LiveTrafficCheck key={recommendation.generatedAt} recommendation={recommendation} apiBaseUrl={environment.trafficApiBaseUrl} />
              </li>
            )}
          </ul>
        )}
        {!map && !nothingToCall && !stayHome && (
          <OtherPicks best={recommendation.best} picks={recommendation.others} compared={ranked.length > 1} onOpen={onOpenMountain} />
        )}
        {!nothingToCall && (
          <p className="picks-count">
            {ranked.length === 1 ? 'One mountain' : `${ranked.length} mountains`} within reach of{' '}
            {recommendation.origin.id === 'gps' ? 'you' : recommendation.origin.shortName}, ranked for {dayLabel}.
            {narrowedToPasses && ' Only mountains on your pass, as you asked.'}
            {!isToday && ' A projection, not a promise. Open a mountain to see how sure each call is.'}
          </p>
        )}
        {filters}
      </div>
      {map || (
        <div className="shell">
          {rows.length + left.length > 0 ? (
            <ol className="snowlist" aria-label="Mountains, best day first">
              {rows.map(({ plan, rank }) => (
                <RankedRow key={plan.mountain.id} plan={plan} rank={rank} onOpen={() => onOpenMountain(plan.mountain.id)} />
              ))}
              {left.map((mountain) => (
                <UnrankedRow key={mountain.id} mountain={mountain} reason={whyLeft(mountain)} onOpen={() => onOpenMountain(mountain.id)} />
              ))}
            </ol>
          ) : (
            searching && empty
          )}
          {ranked.some(isEstimatedDrive) && (
            <p className="snowscreen-note">Drive times are estimated from the route, typical ski traffic and any road report. Not live traffic.</p>
          )}
          {ranked.some(usesGoogleRouting) && <GoogleMapsAttribution className="picks-gmaps" />}
          <Caveats items={recommendation.caveats} />
        </div>
      )}
    </>
  );
}

/** Where the snow is. It answers first, the most by name over that mountain, and then ranks the rest. */
function SnowSection({ mode, rows: all, inView, scope, searching, from, near, loading, failed, clock, demo, filters, map, empty, onOpen }: SectionParts & {
  mode: SnowMode;
  searching: boolean;
  rows: SnowRow[];
  scope: string;
  from: string;
  loading: boolean;
  failed: boolean;
  clock: ClockState;
  onOpen: (mountainId: string) => void;
}) {
  // The answer is about the place chosen; a search only finds a row in the list under it.
  const scoped = all.filter(({ mountain }) => (scope === 'near' ? near.has(mountain.id) : scope === 'all' || mountain.state === scope));
  // "Where is it snowing" has no use for a list of everywhere it isn't. A search still finds any of them, and a mountain with no number still says why.
  const calm = (row: SnowRow) => mode === 'falling' && !loading && !searching && row.value !== null && row.value <= 0;
  const found = all.filter((row) => inView(row.mountain));
  const rows = found.filter((row) => !calm(row));
  const rest = found.length - rows.length;
  const place = scope === 'near' ? `near ${from}` : scope === 'all' ? 'on any mountain' : `in ${ORIGIN_STATE_LABELS[scope]}`;

  // The mountain the answer names stands behind it. The map needs the room more than the picture does.
  const windowRef = useRef<HTMLDivElement | null>(null);
  const leader = !map && !loading && scoped[0]?.value ? scoped[0] : null;
  // Its room is held while the snow loads, so the list below never jumps out from under a thumb.
  const scene = leader !== null || (loading && !map);
  const history = leader?.outlook?.status === 'ok' ? leader.outlook.data : null;
  const moment = useMemo(
    () => (leader ? outlookMoment(leader.mountain, clock.today, clock.now, history) : null),
    [leader, history, clock.today, clock.now],
  );

  return (
    <>
      <div className="shell homesection">
        <div className={`snowhero${scene ? ' has-scene' : ''}`}>
          {leader && moment && <MountainScene mountain={leader.mountain} moment={moment} windowRef={windowRef} className="snowhero-scene" />}
          <p className="snowscreen-lead" aria-live="polite">
            {loading ? 'Checking the snow…' : failed ? "Couldn't reach the snow forecast. Try again in a moment." : leadFor(mode, scoped, place)}
          </p>
          {scene && <div ref={windowRef} className="snowhero-window" />}
        </div>
        {demo}
        {filters}
      </div>
      {map || (
        <div className="shell">
          {rows.length > 0 ? (
            <ol className="snowlist" aria-label={`Mountains, most ${mode} snow first`} aria-busy={loading}>
              {rows.map((row) => (
                <SnowListRow
                  key={row.mountain.id}
                  row={row}
                  mode={mode}
                  rank={scoped.indexOf(row) + 1 || all.indexOf(row) + 1}
                  loading={loading}
                  onOpen={() => onOpen(row.mountain.id)}
                />
              ))}
            </ol>
          ) : (
            found.length === 0 && empty
          )}
          {rest > 0 && rows.length > 0 && <p className="picks-count snowlist-rest">Nothing falling on the other {rest}.</p>}
        </div>
      )}
      <p className="shell snowscreen-note">
        {EXPLAIN[mode]} None of these numbers are a resort's own report.
      </p>
    </>
  );
}

/** The answer before the list: the most snow by name, or plainly that there is none. */
function leadFor(mode: SnowMode, rows: SnowRow[], place: string): string {
  const top = rows.find((row) => row.value !== null);
  if (!top) return `No snow numbers ${place} right now.`;
  const name = top.mountain.name;
  if ((top.value ?? 0) <= 0) {
    if (mode === 'falling') {
      const next = rows.find((row) => (row.tiebreak ?? 0) >= 0.1);
      return next
        ? `Nothing falling ${place} right now. Next to start: ${next.mountain.name}, ${formatSnow('coming', next.tiebreak as number)} in the next 6 hours.`
        : `Nothing falling ${place} right now, or in the next 6 hours.`;
    }
    if (mode === 'coming') return `Nothing in the forecast ${place} over the next five days.`;
    return `No new snow ${place} in the last 24 hours.`;
  }
  const amount = formatSnow(mode, top.value as number);
  if (mode === 'falling') return `Snowing hardest at ${name}: ${amount}.`;
  if (mode === 'coming') return `Most coming in the next five days: ${name}, ${amount}.`;
  return `Most in the last 24 hours: ${name}, ${amount}.`;
}
