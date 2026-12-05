import { DEFAULT_PREFERENCES, DEFAULT_WEIGHTS, OPTIMIZER_CONFIG, type RiderPreferences } from '@/config/weights';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS } from '@/data/origins';
import { addDays, type DateKey } from '@/domain/dates';
import type { Origin } from '@/domain/mountain';
import type { Recommendation, SkiDayPlan } from '@/domain/plan';
import { at, type MinuteOfDay } from '@/domain/time';
import { recommend } from '@/engine/plan';
import { timeZoneForPoint } from '@/lib/geo';
import { createLiveRegistry } from '@/providers/live';
import type { ProviderRegistry } from '@/providers/types';

/**
 * Daily recommendation snapshots for the historical record
 * (docs/historical-record.md).
 *
 * This runs the app's own `recommend()` (the call `App.tsx` makes) for every
 * supported starting city and the next few days, with the live registry
 * pointed at the proxy, and keeps what the engine decided: the ranked field,
 * each contender's score and the factor values that built it. It is built into
 * `server/generated/history-engine.mjs` (vite.history.config.ts) so the
 * scheduled job runs the same engine code the deployed page runs.
 *
 * What is kept is POW NOW's own output, never an upstream feed's content: no
 * road-report text, no lift names or counts, no resort copy, nothing from
 * Google (rankings never call Google; drive times here are the route
 * estimate). Each feed's status, provider name and fetch time is kept so a
 * later reader knows what a score rested on.
 */

/** Today plus the next three days: the days a rider plans with most. */
export const SNAPSHOT_HORIZONS = [0, 1, 2, 3] as const;
/** The ranking runs this many cities at once: the proxy work is I/O, the scoring is a few ms each. */
const CONCURRENCY = 6;

export interface EngineConfig {
  /** Each scoring factor's weight. */
  weights: typeof DEFAULT_WEIGHTS.factors;
  optimizer: typeof OPTIMIZER_CONFIG;
  preferences: Omit<RiderPreferences, 'originId'>;
}

export interface ContenderSnapshot {
  mountainId: string;
  rank: number;
  /** 0..10, the number on the card; withheld by the UI when `noCallCause` is set, kept here as computed. */
  score: number;
  raw: number;
  uncappedRaw: number;
  confidence: string;
  snowState: string;
  operationalState: string;
  noCallCause: string | null;
  timingIssue: string | null;
  travelBasis: string;
  freshSnowIn: number | null;
  /** Measured snow depth at the station the app shows for this mountain, inches, when it had one. */
  stationSnowDepthIn: number | null;
  departure: { leave: MinuteOfDay; arrive: MinuteOfDay; firstTurn: MinuteOfDay; driveMinutes: number } | null;
  return: { leave: MinuteOfDay; home: MinuteOfDay; driveMinutes: number } | null;
  prime: { start: MinuteOfDay; end: MinuteOfDay; peakQuality: number } | null;
  /** Every scoring factor's value, 0..100. Its weight is in the snapshot's engine config. */
  factors: Record<string, number>;
  /** The factors that fell back to a neutral prior because their data was missing. */
  imputed: string[];
  penalties: { label: string; points: number }[];
  risks: { key: string; severity: string; source: string }[];
  /** What each feed was when the score was made, by label: status, provider and fetch time only. */
  feeds: Record<string, { status: string; provider: string; fetchedAt: string | null }>;
}

export interface RecommendationSnapshotRow {
  originId: string;
  targetDate: DateKey;
  horizonDays: number;
  generatedAt: string;
  plannedFromMinute: MinuteOfDay;
  timeZone: string;
  summary: {
    bestMountainId: string;
    contenders: number;
    noneOpen: boolean;
    noneConfirmedOpen: boolean;
    noCallCause: string | null;
  };
  contenders: ContenderSnapshot[];
}

export interface SnapshotFailure {
  originId: string;
  horizonDays: number;
  targetDate: DateKey | null;
  error: string;
}

export function engineConfig(): EngineConfig {
  const { originId: _origin, ...preferences } = DEFAULT_PREFERENCES;
  return { weights: DEFAULT_WEIGHTS.factors, optimizer: OPTIMIZER_CONFIG, preferences };
}

/** The local date and minute at `nowMs` in `timeZone`. */
export function localClock(nowMs: number, timeZone: string): { today: DateKey; now: MinuteOfDay } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(nowMs))
      .map((part) => [part.type, part.value]),
  );
  return { today: `${parts.year}-${parts.month}-${parts.day}`, now: at(Number(parts.hour), Number(parts.minute)) };
}

const round = (value: number, places = 1): number => Math.round(value * 10 ** places) / 10 ** places;

export function contenderSnapshot(plan: SkiDayPlan, rank: number): ContenderSnapshot {
  return {
    mountainId: plan.mountain.id,
    rank,
    score: plan.score.score,
    raw: round(plan.score.raw),
    uncappedRaw: round(plan.score.uncappedRaw),
    confidence: plan.score.confidence,
    snowState: plan.snowState,
    operationalState: plan.operationalState,
    noCallCause: plan.noCallCause,
    timingIssue: plan.timingIssue,
    travelBasis: plan.travelBasis,
    freshSnowIn: plan.freshSnowIn === null ? null : round(plan.freshSnowIn),
    stationSnowDepthIn: plan.snowpack?.snowDepthIn ?? null,
    departure: plan.departure
      ? {
          leave: plan.departure.departure,
          arrive: plan.departure.arrival,
          firstTurn: plan.departure.firstTurn,
          driveMinutes: plan.departure.driveMinutes,
        }
      : null,
    return: plan.return
      ? { leave: plan.return.departure, home: plan.return.homeArrival, driveMinutes: plan.return.driveMinutes }
      : null,
    prime: plan.snowClock.prime
      ? { start: plan.snowClock.prime.start, end: plan.snowClock.prime.end, peakQuality: round(plan.snowClock.prime.peakQuality) }
      : null,
    factors: Object.fromEntries(plan.score.factors.map((factor) => [factor.key, round(factor.value)])),
    imputed: plan.score.factors.filter((factor) => factor.imputed).map((factor) => factor.key),
    penalties: plan.score.penalties.map((penalty) => ({ label: penalty.label, points: round(penalty.points) })),
    risks: plan.score.risks.map((risk) => ({ key: risk.key, severity: risk.severity, source: risk.source })),
    feeds: Object.fromEntries(
      plan.dataSources.map((source) => [source.label, { status: source.status, provider: source.provider, fetchedAt: source.fetchedAt ?? null }]),
    ),
  };
}

export function snapshotRow(
  recommendation: Recommendation,
  meta: { originId: string; horizonDays: number; generatedAt: string; plannedFromMinute: MinuteOfDay; timeZone: string },
): RecommendationSnapshotRow {
  return {
    ...meta,
    targetDate: recommendation.date,
    summary: {
      bestMountainId: recommendation.best.mountain.id,
      contenders: recommendation.all.length,
      noneOpen: recommendation.noneOpen,
      noneConfirmedOpen: recommendation.noneConfirmedOpen,
      noCallCause: recommendation.noCallCause,
    },
    contenders: recommendation.all.map((plan, index) => contenderSnapshot(plan, index + 1)),
  };
}

export interface SnapshotOptions {
  /** The proxy the live registry reads through (the scheduled job dispatches it in-process). */
  apiBaseUrl: string;
  nowMs: number;
  origins?: Origin[];
  horizons?: readonly number[];
  /** Tests pass their own; production builds the live registry. */
  registry?: ProviderRegistry;
}

/**
 * One snapshot per city and day. A city whose ranking throws is reported in
 * `failures` and the rest carry on: one bad feed never costs the whole day.
 */
export async function snapshotRecommendations(options: SnapshotOptions): Promise<{
  config: EngineConfig;
  rows: RecommendationSnapshotRow[];
  failures: SnapshotFailure[];
}> {
  const registry = options.registry ?? createLiveRegistry({ trafficApiBaseUrl: options.apiBaseUrl });
  const origins = options.origins ?? ORIGINS;
  const horizons = options.horizons ?? SNAPSHOT_HORIZONS;
  const tasks = origins.flatMap((origin) => horizons.map((horizonDays) => ({ origin, horizonDays })));
  const rows: RecommendationSnapshotRow[] = [];
  const failures: SnapshotFailure[] = [];

  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const { origin, horizonDays } = tasks[next++]!;
      let date: DateKey | null = null;
      try {
        const timeZone = timeZoneForPoint(origin.coordinates);
        const clock = localClock(options.nowMs, timeZone);
        date = addDays(clock.today, horizonDays);
        // As the app plans: today from the current minute, a later day from a normal 6 a.m. start.
        const plannedFrom = horizonDays === 0 ? clock.now : at(6, 0);
        const recommendation = await recommend(registry, {
          mountains: MOUNTAINS,
          origin,
          date,
          today: clock.today,
          now: plannedFrom,
          preferences: { ...DEFAULT_PREFERENCES, originId: origin.id },
        });
        rows.push(
          snapshotRow(recommendation, {
            originId: origin.id,
            horizonDays,
            generatedAt: recommendation.generatedAt,
            plannedFromMinute: plannedFrom,
            timeZone,
          }),
        );
      } catch (error) {
        failures.push({ originId: origin.id, horizonDays, targetDate: date, error: error instanceof Error ? error.message : String(error) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
  rows.sort((a, b) => (a.originId === b.originId ? a.horizonDays - b.horizonDays : a.originId < b.originId ? -1 : 1));
  return { config: engineConfig(), rows, failures };
}
