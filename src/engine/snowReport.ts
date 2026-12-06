import type { SnowHistory } from '@/domain/conditions';
import type { Mountain } from '@/domain/mountain';
import { type Availability, unavailable } from '@/domain/provenance';
import type { SnowpackObservation } from '@/domain/snowpack';
import type { ProviderContext, ProviderRegistry } from '@/providers/types';
import type { SnowOutlooks } from './snowOutlook';

/**
 * The cross-mountain snow picture: where it fell, where it is falling, where
 * it is coming. Every number keeps the kind of evidence behind it:
 *  - `measured`: a SNOTEL station's own depth change, near but not at the
 *    resort, and a floor (settling eats into it);
 *  - `modeled`: the weather model's number for a several-kilometre cell;
 *  - `forecast`: the model's projection.
 * Resort-reported totals have no source in this app yet, so none of these
 * are a resort's own report and nothing is labelled as one. A mountain with
 * no number is ranked last and says why, never shown as zero.
 */
export type SnowMode = 'fallen' | 'falling' | 'coming';
export type SnowKind = 'measured' | 'modeled' | 'forecast';

export interface SnowRow {
  mountain: Mountain;
  /** Inches (inches per hour for `falling`); `null` when no source covers it. */
  value: number | null;
  kind: SnowKind;
  /** Breaks ties in the ranking: for `falling`, the next six hours, so "nothing now" still sorts by what's about to start. */
  tiebreak: number | null;
  /** The secondary number, already worded: `Model 3.1"`, `0.8" in the next 6 hours`. */
  detail: string | null;
  /** For a measured number: which station, and how far from the mountain. */
  station: { name: string; distanceMiles: number } | null;
  /** Why there is no number, when `value` is null. */
  missing: string | null;
  /** The five-day forecast strip, for `coming`. */
  outlook: Availability<SnowHistory> | undefined;
}

export type StationReadings = Record<string, Availability<SnowpackObservation>>;

/** Every mapped mountain's station reading, batched when the provider can batch. */
export async function loadStationReadings(
  registry: ProviderRegistry,
  mountains: Mountain[],
  context: ProviderContext,
): Promise<StationReadings> {
  const snowpack = registry.snowpack;
  if (snowpack.getSnowpacks) return snowpack.getSnowpacks(mountains, context);
  const entries = await Promise.all(
    mountains.map(async (mountain): Promise<[string, Availability<SnowpackObservation>]> => {
      try {
        return [mountain.id, await snowpack.getSnowpack(mountain, context)];
      } catch (error) {
        return [mountain.id, unavailable(snowpack.id, error instanceof Error ? error.message : 'Snowpack request failed.')];
      }
    }),
  );
  return Object.fromEntries(entries);
}

const inches = (value: number): string => `${value.toFixed(value < 10 ? 1 : 0)}"`;

export function snowRow(mode: SnowMode, mountain: Mountain, outlooks: SnowOutlooks | null, stations: StationReadings | null): SnowRow {
  const outlook = outlooks?.[mountain.id];
  const history = outlook?.status === 'ok' ? outlook.data : null;
  const recent = history?.recent ?? null;
  const base = { mountain, detail: null, station: null, missing: null, outlook, tiebreak: null };

  if (mode === 'coming') {
    return history
      ? { ...base, value: history.futureTotalIn, kind: 'forecast' }
      : { ...base, value: null, kind: 'forecast', missing: 'No forecast for this mountain right now.' };
  }

  if (mode === 'falling') {
    if (!recent) return { ...base, value: null, kind: 'modeled', missing: 'No hourly forecast for this mountain right now.' };
    return {
      ...base,
      value: recent.nowInPerHour,
      kind: 'modeled',
      tiebreak: recent.next6hIn,
      detail: recent.next6hIn >= 0.1 ? `${inches(recent.next6hIn)} in the next 6 hours` : 'Nothing in the next 6 hours',
    };
  }

  // Fallen: a station's measurement where there is one, the model elsewhere. A saved reading (NRCS down)
  // is not "the last 24 hours", so the model answers for that mountain until NRCS is back.
  const reading = stations?.[mountain.id];
  const measured =
    reading?.status === 'ok' && !reading.data.stale && reading.data.depthChange24hIn !== null ? reading.data : null;
  if (measured) {
    return {
      ...base,
      // A settling pack reads negative; no new snow is zero, not less.
      value: Math.max(0, measured.depthChange24hIn ?? 0),
      kind: 'measured',
      detail: recent ? `Model ${inches(recent.last24hIn)}` : null,
      station: { name: measured.stationName, distanceMiles: measured.distanceMiles },
    };
  }
  if (recent) return { ...base, value: recent.last24hIn, kind: 'modeled' };
  return { ...base, value: null, kind: 'modeled', missing: 'No snowfall reading for this mountain right now.' };
}

/** Most first; a mountain with no number goes last (never guessed into the order), then by name. */
export function rankSnow(rows: SnowRow[]): SnowRow[] {
  return [...rows].sort(
    (a, b) =>
      Number(a.value === null) - Number(b.value === null) ||
      (b.value ?? 0) - (a.value ?? 0) ||
      (b.tiebreak ?? 0) - (a.tiebreak ?? 0) ||
      a.mountain.name.localeCompare(b.mountain.name),
  );
}

/** How much a number is, for colour: nothing, a dusting, a real refresh, deep (inches; inches per hour while falling). */
export function snowLevel(mode: SnowMode, value: number | null): 0 | 1 | 2 | 3 {
  if (value === null || value <= 0) return 0;
  const [light, moderate, deep] = mode === 'falling' ? [0.05, 0.5, 1] : mode === 'coming' ? [1, 6, 12] : [0.5, 4, 8];
  if (value >= deep) return 3;
  if (value >= moderate) return 2;
  return value >= light ? 1 : 0;
}

export function formatSnow(mode: SnowMode, value: number): string {
  return mode === 'falling' ? `${value.toFixed(1)}"/hr` : inches(value);
}
