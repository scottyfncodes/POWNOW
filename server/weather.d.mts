import type { WeatherKind, WeatherPoint, WeatherSpan } from './openMeteo.mjs';
export interface WeatherEntry {
  payload: unknown;
  fetchedAt: number;
}
export interface WeatherStore {
  getMany(keys: string[]): Promise<Map<string, WeatherEntry>>;
  putMany(entries: (WeatherEntry & { key: string })[]): Promise<void>;
}
export const REFRESH_MS: Record<WeatherSpan, number>;
export const STALE_LIMIT_MS: number;
export const BACKOFF_MS: number;
export const UPSTREAM_BATCH: number;
export interface WeatherService {
  get(kind: WeatherKind, span: WeatherSpan, points: WeatherPoint[], nowMs?: number): Promise<(WeatherEntry | null)[]>;
  stats: { upstreamRequests: number; upstreamLocations: number; upstreamFailures: number; servedStale: number };
  isFresh(span: WeatherSpan, entry: WeatherEntry | null, nowMs: number): boolean;
}
export function createWeatherService(options?: {
  store?: WeatherStore | null;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  log?: Pick<Console, 'warn' | 'info'>;
}): WeatherService;
export function createNeonWeatherStore(sql: { query(text: string, params?: unknown[]): Promise<any[]> }): WeatherStore;
