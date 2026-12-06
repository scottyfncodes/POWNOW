export const SNOTEL_ENDPOINT: string;
export const SNOTEL_BATCH_MAX: number;
export const DATA_TIMEOUT_MS: number;
export const META_TIMEOUT_MS: number;
export const META_TTL_MS: number;
export const META_STALE_LIMIT_MS: number;
export const LAST_GOOD_LIMIT_MS: number;
export const BREAKER_MS: number;
export const RETRY_WAIT_MS: number;
export function isTriplet(value: unknown): value is string;
export function isoDateDaysAgo(days: number, nowMs?: number): string;
export class SnotelUpstreamError extends Error {
  request: 'data' | 'metadata';
  kind: 'timeout' | 'network' | 'status' | 'shape' | 'unavailable';
  constructor(request: string, kind: string, detail: unknown);
}
export interface SnotelReading {
  stationId: string;
  stationName: string | null;
  elevationFt: number | null;
  latitude: number | null;
  longitude: number | null;
  series: { date: string; snowDepthIn: number | null; sweIn: number | null }[];
  /** When NRCS gave out these values: this request, or earlier for a stale reading. */
  sourceTimestamp: string;
  /** True when NRCS did not answer for this station now and this is a remembered or stored reading. */
  stale?: boolean;
}
export interface SnotelDailyValue {
  elementCode: string;
  date: string;
  /** null when NRCS sent no number for that day: never zero. */
  value: number | null;
  qcFlag: string | null;
  qaFlag: string | null;
}
export interface SnotelStationMeta {
  stationTriplet: string;
  name?: string;
  elevation?: number;
  latitude?: number;
  longitude?: number;
  dataTimeZone?: number;
  [key: string]: unknown;
}
export interface SnotelService {
  readings(triplets: string[], days: number): Promise<{ readings: Record<string, SnotelReading | null>; stale: boolean }>;
  daily(
    triplets: string[],
    options: { beginDate: string; endDate: string; elements?: string[]; flags?: boolean },
  ): Promise<Record<string, SnotelDailyValue[]>>;
  stationsFor(triplets: string[]): Promise<Map<string, SnotelStationMeta | null>>;
  stats: {
    dataRequests: number;
    metaRequests: number;
    failures: number;
    servedStale: number;
    skippedWhileDown: number;
    retriesOutwaited: number;
    storedReadings: number;
    breakerOpenUntil: string | null;
    lastFailure: { at: string; request: string; kind: string; elapsedMs: number } | null;
  };
}
export function createSnotelService(options?: {
  fetchImpl?: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
  baseUrl?: string;
  log?: Pick<Console, 'warn'>;
  now?: () => number;
  fallback?: SnotelFallback | null;
}): SnotelService;
/** Stored readings and station identities, for stations NRCS does not answer for. */
export interface SnotelFallback {
  readings(triplets: string[], days: number): Promise<Record<string, SnotelReading>>;
  stations(triplets: string[]): Promise<Record<string, SnotelStationMeta>>;
}
export function createNeonSnotelFallback(sql: { query(text: string, params?: unknown[]): Promise<any[]> }): SnotelFallback;
export function newerReading(a: SnotelReading | null, b: SnotelReading | null): SnotelReading | null;
export function readingFrom(
  triplet: string,
  values: SnotelDailyValue[] | undefined,
  station: SnotelStationMeta | null | undefined,
  fetchedAt: number,
): SnotelReading | null;
