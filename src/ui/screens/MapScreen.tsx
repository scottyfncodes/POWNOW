import { type ReactNode, useMemo, useState } from 'react';
import { DEFAULT_PREFERENCES, type RiderPreferences } from '@/config/weights';
import { MOUNTAINS, findMountain } from '@/data/mountains';
import { mountainProfileFor } from '@/data/mountainProfiles';
import type { Origin } from '@/domain/mountain';
import type { SkiDayPlan } from '@/domain/plan';
import type { DateKey } from '@/domain/dates';
import { at, formatDuration } from '@/domain/time';
import { makeContext } from '@/engine/inputs';
import { recommend } from '@/engine/plan';
import type { ListSnow } from '@/engine/snowOutlook';
import { resolveAccessRoutes } from '@/engine/routing';
import { travelAt } from '@/engine/travel';
import { MAP_TRAFFIC_REASON, withoutLiveTraffic } from '@/providers/live/unavailable';
import type { ProviderRegistry } from '@/providers/types';
import type { ClockState } from '@/ui/hooks/useClock';
import { useAsync } from '@/ui/hooks/useRecommendation';
import { tierFor } from '@/ui/scoreTier';
import { MountainMap, type MapRoutePreview, type MountainMarkerInfo, type SnowPin } from '@/ui/components/MountainMap';
import { MountainProfile } from '@/ui/components/MountainProfile';
import { NavigateLinks } from '@/ui/components/NavigateLinks';
import { OriginPicker } from '@/ui/components/OriginPicker';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import { EstimateTag, isEstimatedDrive } from '@/ui/components/DriveSource';

type RouteResult = { kind: 'ok'; preview: MapRoutePreview } | { kind: 'unavailable'; message: string };

export interface MapScreenProps {
  registry: ProviderRegistry;
  /** Every mountain's next five days of snow, for the selected mountain's sheet. */
  snow?: ListSnow;
  clock: ClockState;
  /** The day the pins and the sheet are ranked for. Today unless said otherwise. */
  date?: DateKey;
  /** `null` until the rider has said where they start: every mountain, no ranking and no drive. */
  origin: Origin | null;
  onOriginChange: (origin: Origin) => void;
  preferences?: RiderPreferences;
  /** Leave the map for the mountain's whole day on its own screen. */
  onOpenMountain: (mountainId: string) => void;
  /** Leave the map for the mountain's own profile — facts and logistics, no ranking. */
  onOpenProfile?: (mountainId: string) => void;
  /**
   * Inside the page: no header, intro or origin picker of its own (the page
   * has them). With `snowPins`, the pins show snow instead of the score tier.
   */
  embedded?: boolean;
  snowPins?: Record<string, SnowPin | undefined>;
}

/**
 * The browsing path: MAP → SELECT MOUNTAIN → MOUNTAIN PROFILE, with the map
 * staying visible the whole time, and one tap more for the mountain's whole
 * day on its own screen.
 *
 * The map itself renders the instant it mounts — mountain identity needs no
 * network call. Ranking (score, verdict, "BEST NOW") comes from one shared
 * `recommend()` call, the *same* multi-mountain pipeline the ranked picks run —
 * this is not a second scoring system, and it is not a per-marker or
 * per-tap fetch. Selecting a mountain reads its plan out of that
 * already-computed result: no additional network request.
 *
 * With live data the map's ranking runs without Google traffic
 * (`MAP_TRAFFIC_REASON`), so a tap never costs a Google call and no Google
 * drive time or road line is drawn on this non-Google map. In demo mode the
 * simulated drive is shown as before.
 */
export function MapScreen({
  registry,
  snow,
  clock,
  date = clock.today,
  origin,
  onOriginChange,
  preferences,
  onOpenMountain,
  onOpenProfile,
  embedded = false,
  snowPins,
}: MapScreenProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // On a phone the sheet opens as a short peek card over the map; the rider
  // pulls it up for everything else. Wider screens always show it in full.
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const selectedMountain = selectedId ? (findMountain(selectedId) ?? null) : null;
  // Live traffic is Google's: never on this map. A demo registry keeps its simulated drives.
  const liveTraffic = registry.traffic.id === 'google-routes';
  const mapRegistry = useMemo(() => withoutLiveTraffic(registry, MAP_TRAFFIC_REASON), [registry]);

  const recState = useAsync<{ all: SkiDayPlan[]; bestId: string }>(
    async () => {
      if (!origin) throw new Error('No starting point yet.');
      const recommendation = await recommend(mapRegistry, {
        mountains: MOUNTAINS,
        origin,
        date,
        today: clock.today,
        now: date === clock.today ? clock.now : at(6, 0),
        preferences: preferences ?? DEFAULT_PREFERENCES,
      });
      // No BEST NOW pin on a day ahead, a day nobody can call, or a mountain that isn't open.
      const pinless = date !== clock.today || recommendation.best.noCall || recommendation.noneConfirmedOpen;
      return { all: recommendation.all, bestId: pinless ? '' : recommendation.best.mountain.id };
    },
    // `clock.now` is read inside but deliberately not a dependency: the
    // whole-map ranking must not re-run every minute the tab is open.
    [origin?.id, origin?.coordinates.lat, origin?.coordinates.lon, date, clock.today, preferences],
    { enabled: origin !== null },
  );

  const plans = recState.status === 'ready' ? recState.data.all : null;
  const bestMountainId = recState.status === 'ready' ? recState.data.bestId : null;
  const selectedPlan = plans?.find((plan) => plan.mountain.id === selectedId) ?? null;

  const markerInfo = useMemo(() => {
    if (!plans) return undefined;
    const info: Record<string, MountainMarkerInfo> = {};
    for (const plan of plans) {
      info[plan.mountain.id] = {
        score: plan.score.score,
        tier: plan.offSeasonMessage || plan.noCall ? null : tierFor(plan.score.score),
        freshSnowIn: plan.freshSnowIn,
        driveMinutes: plan.departure?.driveMinutes ?? null,
      };
    }
    return info;
  }, [plans]);

  // Demo mode only: a mountain the shared ranking hasn't covered yet (still
  // loading, or the call failed) gets its simulated drive on its own. Live
  // mode never fetches a drive for the map.
  const needsFallback = origin !== null && !liveTraffic && selectedMountain !== null && !selectedPlan && recState.status !== 'loading';

  const fallbackRouteState = useAsync(
    async (): Promise<RouteResult | null> => {
      if (!selectedMountain || !origin) return null;
      const [route] = resolveAccessRoutes(selectedMountain, origin);
      if (!route) return { kind: 'unavailable', message: 'No route known from this origin.' };
      const context = makeContext(date, clock.today, clock.now);
      const availability = await registry.traffic.getTravelCurve(route, 'outbound', context);
      if (availability.status !== 'ok') return { kind: 'unavailable', message: "Couldn't reach the route service." };
      const curve = availability.data;
      const estimate = travelAt(curve, clock.now);
      return {
        kind: 'ok',
        preview: {
          durationMinutes: Math.round(estimate.durationMinutes),
          distanceMiles: curve.distanceMiles ?? route.distanceMiles ?? null,
          trafficAware: false,
          // The demo model has no road geometry; the map draws a clearly marked approximate line.
          routePoints: null,
        },
      };
    },
    // `clock.now` is read inside but deliberately not a dependency: the
    // fallback should not re-run every minute the tab is open.
    [selectedMountain?.id, origin?.id, origin?.coordinates.lat, origin?.coordinates.lon, date, clock.today],
    { enabled: needsFallback },
  );

  const mapRoute = useMemo((): MapRoutePreview | 'loading' | 'error' | null => {
    // No drive and no road line on the map from live traffic: see MAP_TRAFFIC_REASON.
    if (!selectedMountain || !origin || liveTraffic) return null;
    if (selectedPlan) {
      if (!selectedPlan.departure) return 'error';
      return {
        durationMinutes: Math.round(selectedPlan.departure.driveMinutes),
        distanceMiles: selectedPlan.routeDistanceMiles,
        trafficAware: false,
        // The demo model has no road geometry; the map draws a clearly marked approximate line.
        routePoints: null,
      };
    }
    if (!needsFallback) return 'loading';
    if (fallbackRouteState.status === 'loading' || fallbackRouteState.status === 'idle') return 'loading';
    if (fallbackRouteState.status === 'error') return 'error';
    if (!fallbackRouteState.data) return null;
    return fallbackRouteState.data.kind === 'ok' ? fallbackRouteState.data.preview : 'error';
  }, [selectedMountain, selectedPlan, origin, liveTraffic, needsFallback, fallbackRouteState]);

  const fallbackFailure =
    fallbackRouteState.status === 'ready' && fallbackRouteState.data?.kind === 'unavailable'
      ? fallbackRouteState.data
      : fallbackRouteState.status === 'error'
        ? { message: "Couldn't reach the route service." }
        : null;

  const Wrapper = embedded ? EmbeddedMap : FullScreenMap;
  return (
    <Wrapper>
      {!embedded && <ScreenHeader title="MAP" />}
      {!embedded && (
      <div className="mapscreen-top shell" role="region" aria-label="Map options">
        <p className="mapscreen-intro">
          Every mountain{origin && `, relative to ${origin.id === 'gps' ? 'your location' : origin.shortName}`}.{' '}
          {liveTraffic ? "Tap one for today's snow and its profile." : "Tap one for the drive, today's snow and its profile."}
        </p>

        <OriginPicker origin={origin} onChange={onOriginChange} />

        {registry.usingDemoData ? (
          <p className="home-demo mapscreen-demo">
            <span className="chip chip-demo">DEMO DATA</span>
            <span>No live feeds connected. Every number is simulated.</span>
          </p>
        ) : null}
      </div>
      )}

      <div role={embedded ? undefined : 'main'} className="mapscreen-body mapscreen-split">
        <MountainMap
          mountains={MOUNTAINS}
          origin={origin}
          selectedMountainId={selectedId}
          onSelectMountain={(id) => {
            setSelectedId(id);
            setSheetExpanded(false);
          }}
          route={mapRoute}
          // In snow mode the pins say how much snow; the score tier and BEST NOW would compete with it.
          markerInfo={snowPins ? undefined : markerInfo}
          bestMountainId={snowPins ? null : bestMountainId}
          snowPins={snowPins}
        />

        {selectedMountain && (
          <div
            className={`mapscreen-profile mapscreen-sheet${sheetExpanded ? ' is-expanded' : ' is-peek'}`}
            role="region"
            aria-label={`${selectedMountain.name} on the map`}
          >
            <div className="mapscreen-sheet-head">
              <button
                type="button"
                className="mapscreen-sheet-handle"
                aria-label={sheetExpanded ? 'Collapse mountain details' : 'Expand mountain details'}
                aria-expanded={sheetExpanded}
                onClick={() => setSheetExpanded((value) => !value)}
              >
                <span aria-hidden="true" />
              </button>
              <div className="shell mapscreen-peek">
                <div className="mapscreen-peek-top">
                  <div className="mapscreen-peek-identity">
                    <span className="mapscreen-peek-name">{selectedMountain.name}</span>
                    <span className="mapscreen-peek-sub">
                      {selectedPlan && !selectedPlan.offSeasonMessage ? selectedPlan.verdict : selectedMountain.region}
                    </span>
                  </div>
                  {selectedPlan && !selectedPlan.offSeasonMessage && !selectedPlan.noCall && (
                    <span className={`mapscreen-peek-score is-${tierFor(selectedPlan.score.score)}`}>
                      <span className="numeral">{selectedPlan.score.score.toFixed(1)}</span>
                      <span className="visually-hidden"> out of 10</span>
                    </span>
                  )}
                </div>
                <dl className="mapscreen-peek-facts">
                  {origin && !liveTraffic && (
                    <div>
                      <dt>Drive</dt>
                      <dd className="numeral">
                        {mapRoute && mapRoute !== 'loading' && mapRoute !== 'error'
                          ? formatDuration(mapRoute.durationMinutes)
                          : mapRoute === 'loading'
                            ? '…'
                            : '–'}
                        {selectedPlan && isEstimatedDrive(selectedPlan) && <EstimateTag />}
                      </dd>
                    </div>
                  )}
                  {origin && (
                    <div>
                      <dt>New snow</dt>
                      <dd className="numeral">
                        {selectedPlan?.freshSnowIn != null ? `${selectedPlan.freshSnowIn.toFixed(1)}″` : '–'}
                      </dd>
                    </div>
                  )}
                  {snow && (
                    <div>
                      <dt>Next 5 days</dt>
                      <dd className="numeral">{nextFiveDays(snow, selectedMountain.id)}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Vertical</dt>
                    <dd className="numeral">{selectedMountain.elevations.verticalFt.toLocaleString()}′</dd>
                  </div>
                </dl>
                <div className="mapscreen-peek-actions">
                  {onOpenProfile && (
                    <button type="button" className="button button-quiet" onClick={() => onOpenProfile(selectedMountain.id)}>
                      Profile
                    </button>
                  )}
                  <button type="button" className="button mapscreen-fullplan" onClick={() => onOpenMountain(selectedMountain.id)}>
                    Full day plan<span className="visually-hidden"> for {selectedMountain.name}</span>{' '}
                    <span aria-hidden="true">→</span>
                  </button>
                  <button
                    type="button"
                    className="mapscreen-peek-more"
                    aria-expanded={sheetExpanded}
                    onClick={() => setSheetExpanded((value) => !value)}
                  >
                    {sheetExpanded ? 'Less' : 'More'} <span aria-hidden="true">{sheetExpanded ? '↓' : '↑'}</span>
                  </button>
                </div>
              </div>
            </div>
            <div className="mapscreen-sheet-body">
              <div className="shell">
                {selectedPlan ? (
                  <MountainProfile plan={selectedPlan} reference={mountainProfileFor(selectedMountain.id)} now={clock.now} />
                ) : (
                  <section className="panel mapscreen-route" aria-live="polite">
                    <h2 className="section-title">Route to {selectedMountain.shortName}</h2>
                    {origin && liveTraffic && <p className="faint">{MAP_TRAFFIC_REASON}</p>}
                    {mapRoute === 'loading' && <p className="faint">Checking the route…</p>}
                    {mapRoute === 'error' && (
                      <p className="mapscreen-route-error">
                        Couldn't get a route right now. {fallbackFailure?.message} We won't guess at a time or distance.
                      </p>
                    )}
                    {mapRoute && mapRoute !== 'loading' && mapRoute !== 'error' && (
                      <dl className="mapscreen-route-stats">
                        <div>
                          <dt>Drive time</dt>
                          <dd className="numeral">{formatDuration(mapRoute.durationMinutes)}</dd>
                        </div>
                        <div>
                          <dt>Distance</dt>
                          <dd className="numeral">
                            {mapRoute.distanceMiles != null ? `${Math.round(mapRoute.distanceMiles)} mi` : '–'}
                          </dd>
                        </div>
                        <div>
                          <dt>Traffic</dt>
                          <dd>{mapRoute.trafficAware ? 'Traffic-aware' : registry.usingDemoData ? 'Demo estimate' : 'Estimate'}</dd>
                        </div>
                      </dl>
                    )}
                    <NavigateLinks
                      destination={selectedMountain.coordinates}
                      destinationLabel={selectedMountain.name}
                      origin={origin?.coordinates}
                    />
                  </section>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </Wrapper>
  );
}

const FullScreenMap = ({ children }: { children: ReactNode }) => <div className="screen mapscreen">{children}</div>;
const EmbeddedMap = ({ children }: { children: ReactNode }) => <div className="mapscreen is-embedded">{children}</div>;

/** The selected mountain's five-day snow total for the sheet: a number, "…" while loading, "–" when unavailable. */
function nextFiveDays(snow: ListSnow, mountainId: string): string {
  if (snow.status === 'loading') return '…';
  const entry = snow.status === 'ready' ? snow.byId[mountainId] : undefined;
  return entry?.status === 'ok' ? `${entry.data.futureTotalIn.toFixed(1)}″` : '–';
}
