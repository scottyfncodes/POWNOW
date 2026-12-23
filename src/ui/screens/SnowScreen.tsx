import { useMemo, useRef, useState } from 'react';
import type { RiderPreferences } from '@/config/weights';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGIN_STATE_LABELS } from '@/data/origins';
import type { Origin } from '@/domain/mountain';
import { makeContext } from '@/engine/inputs';
import {
  formatSnow,
  loadStationReadings,
  rankSnow,
  type SnowKind,
  type SnowMode,
  type SnowRow,
  snowLevel,
  snowRow,
} from '@/engine/snowReport';
import { outlookMoment } from '@/scene/conditions';
import type { ProviderRegistry } from '@/providers/types';
import type { ListSnow } from '@/ui/components/MountainList';
import type { SnowPin } from '@/ui/components/MountainMap';
import { MountainScene } from '@/ui/components/MountainScene';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import type { ClockState } from '@/ui/hooks/useClock';
import { useAsync } from '@/ui/hooks/useRecommendation';
import { MapScreen } from './MapScreen';

export interface SnowScreenProps {
  registry: ProviderRegistry;
  /** Every mountain's snow outlook (the same batch the directory reads). */
  snow: ListSnow;
  clock: ClockState;
  origin: Origin;
  onOriginChange: (origin: Origin) => void;
  preferences?: RiderPreferences;
  onOpenMountain: (mountainId: string) => void;
  onOpenProfile: (mountainId: string) => void;
}

const MODES: { mode: SnowMode; label: string; explain: string }[] = [
  {
    mode: 'fallen',
    label: 'Fallen',
    explain: 'Last 24 hours. A nearby SNOTEL station where there is one (it reads low as new snow settles), the weather model elsewhere.',
  },
  {
    mode: 'falling',
    label: 'Falling',
    explain: "Snowing now, by the weather model's hour in progress. A model's estimate, not radar.",
  },
  { mode: 'coming', label: 'Coming', explain: "The next five days, by the weather model's forecast." },
];

const KIND_CHIP: Record<SnowKind, { label: string; className: string }> = {
  measured: { label: 'Measured', className: 'chip-live' },
  modeled: { label: 'Modeled', className: 'chip-modeled' },
  forecast: { label: 'Forecast', className: 'chip-projected' },
};

const STATES = Object.keys(ORIGIN_STATE_LABELS).filter((state) => MOUNTAINS.some((mountain) => mountain.state === state));

/**
 * Where the snow is, across every mountain: where it fell in the last day,
 * where it is falling now, where it is coming. It answers first (the most
 * snow, by name) and then ranks the rest. Every number names the kind of
 * evidence behind it, and a mountain with no number says so instead of
 * reading zero. The map shows the same numbers on the pins.
 */
export function SnowScreen({ registry, snow, clock, origin, onOriginChange, preferences, onOpenMountain, onOpenProfile }: SnowScreenProps) {
  const [mode, setMode] = useState<SnowMode>('fallen');
  const [view, setView] = useState<'list' | 'map'>('list');
  // Where you start from decides which state you see first; every state is one tap away.
  const [state, setState] = useState<string | null>(() => (origin.state && STATES.includes(origin.state) ? origin.state : null));

  const stations = useAsync(
    () => loadStationReadings(registry, MOUNTAINS, makeContext(clock.today, clock.today, clock.now)),
    [registry, clock.today],
  );

  const outlooks = snow.status === 'ready' ? snow.byId : null;
  const stationData = stations.status === 'ready' ? stations.data : null;
  const loading = snow.status === 'loading' || (mode === 'fallen' && (stations.status === 'loading' || stations.status === 'idle'));

  const allRows = useMemo(
    () => rankSnow(MOUNTAINS.map((mountain) => snowRow(mode, mountain, outlooks, stationData))),
    [mode, outlooks, stationData],
  );
  const rows = state ? allRows.filter((row) => row.mountain.state === state) : allRows;
  const scopeName = (state && ORIGIN_STATE_LABELS[state]) || 'the four states';

  const snowPins = useMemo(() => {
    const pins: Record<string, SnowPin> = {};
    for (const row of allRows) {
      pins[row.mountain.id] = {
        label: row.value === null ? null : formatSnow(mode, row.value),
        level: snowLevel(mode, row.value),
        value: row.value,
      };
    }
    return pins;
  }, [allRows, mode]);

  // The mountain the answer names stands behind it. The map needs the room more than the picture does.
  const windowRef = useRef<HTMLDivElement | null>(null);
  const leader = view === 'list' && !loading && rows[0]?.value ? rows[0] : null;
  const leaderHistory = leader?.outlook?.status === 'ok' ? leader.outlook.data : null;
  const leaderMoment = useMemo(
    () => (leader ? outlookMoment(leader.mountain, clock.today, clock.now, leaderHistory) : null),
    [leader, leaderHistory, clock.today, clock.now],
  );

  const current = MODES.find((entry) => entry.mode === mode)!;

  return (
    <div className="screen snowscreen">
      <ScreenHeader title="SNOW" />
      <div role="main" className="screen-body">
        <div className="shell snowscreen-controls">
          <div className="segmented" role="group" aria-label="Snow">
            {MODES.map((entry) => (
              <button
                key={entry.mode}
                type="button"
                className={`segmented-option${mode === entry.mode ? ' is-active' : ''}`}
                aria-pressed={mode === entry.mode}
                onClick={() => setMode(entry.mode)}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <div className={`snowhero${leader ? ' has-scene' : ''}`}>
            {leader && leaderMoment && (
              <MountainScene mountain={leader.mountain} moment={leaderMoment} windowRef={windowRef} className="snowhero-scene" />
            )}
            <p className="snowscreen-lead" aria-live="polite">
              {loading ? 'Checking the snow…' : snow.status === 'error' ? "Couldn't reach the snow forecast. Try again in a moment." : leadFor(mode, rows, scopeName)}
            </p>
            {leader && <div ref={windowRef} className="snowhero-window" />}
          </div>
          <p className="snowscreen-explain">{current.explain}</p>
          {registry.usingDemoData && (
            <p className="home-demo mapscreen-demo snowscreen-demo">
              <span className="chip chip-demo">DEMO DATA</span>
              <span>No live feeds connected. Every number is simulated.</span>
            </p>
          )}

          <div className="snowscreen-filters">
            <div className="snowscreen-states" role="group" aria-label="State">
              <button type="button" className={`filterchip${state === null ? ' is-active' : ''}`} aria-pressed={state === null} onClick={() => setState(null)}>
                All
              </button>
              {STATES.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`filterchip${state === option ? ' is-active' : ''}`}
                  aria-pressed={state === option}
                  onClick={() => setState(option)}
                >
                  {ORIGIN_STATE_LABELS[option]}
                </button>
              ))}
            </div>
            <div className="segmented segmented-small" role="group" aria-label="View">
              {(['list', 'map'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`segmented-option${view === option ? ' is-active' : ''}`}
                  aria-pressed={view === option}
                  onClick={() => setView(option)}
                >
                  {option === 'list' ? 'List' : 'Map'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {view === 'map' ? (
          <MapScreen
            embedded
            snowPins={loading ? undefined : snowPins}
            registry={registry}
            snow={snow}
            clock={clock}
            origin={origin}
            onOriginChange={onOriginChange}
            preferences={preferences}
            onOpenMountain={onOpenMountain}
            onOpenProfile={onOpenProfile}
          />
        ) : (
          <div className="shell">
            <ol className="snowlist" aria-label={`${scopeName}: ${current.label.toLowerCase()} snow, most first`} aria-busy={loading}>
              {rows.map((row, index) => (
                <SnowListRow key={row.mountain.id} row={row} mode={mode} rank={index + 1} loading={loading} onOpen={onOpenProfile} />
              ))}
            </ol>
          </div>
        )}

        <p className="shell snowscreen-note">
          Resort-reported snow totals aren't connected yet, so none of these numbers are a resort's own report.
        </p>
      </div>
    </div>
  );
}

function SnowListRow({ row, mode, rank, loading, onOpen }: { row: SnowRow; mode: SnowMode; rank: number; loading: boolean; onOpen: (id: string) => void }) {
  const chip = KIND_CHIP[row.kind];
  const has = row.value !== null;
  return (
    <li>
      <button type="button" className={`snowrow${has ? '' : ' is-missing'}`} onClick={() => onOpen(row.mountain.id)}>
        <span className="snowrow-rank numeral" aria-hidden="true">
          {has ? rank : '–'}
        </span>
        <span className="snowrow-identity">
          <span className="snowrow-name">{row.mountain.name}</span>
          <span className="snowrow-sub">
            {row.mountain.region}, {row.mountain.state}
          </span>
          {has && !loading && (
            <span className="snowrow-evidence">
              <span className={`chip ${chip.className} snowrow-chip`}>{chip.label}</span>
              {row.station && (
                <span>
                  {row.station.name}, {row.station.distanceMiles.toFixed(row.station.distanceMiles < 10 ? 1 : 0)} mi
                </span>
              )}
              {row.detail && <span>{row.detail}</span>}
            </span>
          )}
          {!has && !loading && <span className="snowrow-evidence">{row.missing}</span>}
        </span>
        <span className={`snowrow-amount numeral is-level-${snowLevel(mode, row.value)}`}>
          {loading ? '…' : has ? formatSnow(mode, row.value as number) : '–'}
        </span>
      </button>
    </li>
  );
}

/** The answer before the list: the most snow by name, or plainly that there is none. */
function leadFor(mode: SnowMode, rows: SnowRow[], scopeName: string): string {
  const top = rows.find((row) => row.value !== null);
  if (!top) return `No snow numbers for ${scopeName} right now.`;
  const name = top.mountain.name;
  if ((top.value ?? 0) <= 0) {
    if (mode === 'falling') {
      const next = rows.find((row) => (row.tiebreak ?? 0) >= 0.1);
      return next
        ? `Nothing falling in ${scopeName} right now. Next to start: ${next.mountain.name}, ${formatSnow('coming', next.tiebreak as number)} in the next 6 hours.`
        : `Nothing falling in ${scopeName} right now, or in the next 6 hours.`;
    }
    if (mode === 'coming') return `Nothing in the forecast for ${scopeName} over the next five days.`;
    return `No new snow in ${scopeName} in the last 24 hours.`;
  }
  const amount = formatSnow(mode, top.value as number);
  if (mode === 'falling') return `Snowing hardest at ${name}: ${amount}.`;
  if (mode === 'coming') return `Most coming in the next five days: ${name}, ${amount}.`;
  return `Most in the last 24 hours: ${name}, ${amount}.`;
}
