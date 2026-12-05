/** Type surface for `server/history.mjs`, for tests. */
export const HISTORY_JOBS: string[];
export const HOURLY_HISTORY_HOURS: number;
export const OBSERVATION_LOOKBACK_DAYS: number;
export const SNOTEL_ELEMENTS: Record<string, string>;

export interface ForecastDay {
  date: string;
  leadDays: number;
  hours: number;
  precipMm: number | null;
  snowfallCm: number | null;
  tempMinC: number | null;
  tempMaxC: number | null;
  windMaxKmh: number | null;
  gustMaxKmh: number | null;
  cloudMeanPct: number | null;
  visibilityMinM: number | null;
  freezingLevelMinM: number | null;
  precipProbabilityMaxPct: number | null;
}
export interface ForecastSnapshotRow {
  pointKey: string;
  span: string;
  issuedAt: string;
  source: string;
  model: string;
  mountainIds: string[];
  latitude: number;
  longitude: number;
  elevationM: number;
  timezone: string;
  hourlyStart: string | null;
  precipitationMm: (number | null)[] | null;
  snowfallCm: (number | null)[] | null;
  temperatureC: (number | null)[] | null;
  daily: ForecastDay[];
}
export function forecastSnapshot(key: string, span: string, entry: { payload: unknown; fetchedAt: number } | null, mountainIds: string[]): ForecastSnapshotRow | null;

export interface JobOutcome {
  counts: Record<string, unknown>;
  errors: Record<string, unknown>[];
  failed?: boolean;
}
export function snotelToday(nowMs: number): string;
export function runObservationJob(options: { snotel: unknown; store: unknown; runId: number; nowMs: number }): Promise<JobOutcome>;
export function configHash(config: unknown): string;
export function historyCaller(req: { headers?: Record<string, unknown> }, secrets: { cronSecret: string; opsToken: string }): 'cron' | 'manual' | null;
export function historyAllowed(config: { serverless: boolean; runtimeEnv: string | null }): boolean;
export function createHistoryStore(sql: { query(text: string, params?: unknown[]): Promise<Record<string, unknown>[]> }): unknown;

export interface HistoryRun {
  runId: number;
  job: string;
  status: 'ok' | 'partial' | 'failed';
  counts: Record<string, unknown>;
  errors: Record<string, unknown>[];
}
export function runHistoryJob(job: string, deps: Record<string, unknown>): Promise<HistoryRun>;
