export const SNOTEL_ENDPOINT: string;
export const SNOTEL_BATCH_MAX: number;
export const DATA_TIMEOUT_MS: number;
export const META_TIMEOUT_MS: number;
export const META_TTL_MS: number;
export const META_STALE_LIMIT_MS: number;
export const LAST_GOOD_LIMIT_MS: number;
export function isTriplet(value: unknown): value is string;
export function isoDateDaysAgo(days: number, nowMs?: number): string;
export class SnotelUpstreamError extends Error {
  request: 'data' | 'metadata';
  kind: 'timeout' | 'network' | 'status' | 'shape';
  constructor(request: string, kind: string, detail: unknown);
}
export interface SnotelReading {
  stationId: string;
  stationName: string | null;
  elevationFt: number | null;
  latitude: number | null;
  longitude: number | null;
  series: { date: string; snowDepthIn: number | null; sweIn: number | null }[];
  sourceTimestamp: string;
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
    lastFailure: { at: string; request: string; kind: string; elapsedMs: number } | null;
  };
}
export function createSnotelService(options?: {
  fetchImpl?: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
  baseUrl?: string;
  log?: Pick<Console, 'warn'>;
  now?: () => number;
}): SnotelService;
export function readingFrom(
  triplet: string,
  values: SnotelDailyValue[] | undefined,
  station: SnotelStationMeta | null | undefined,
  fetchedAt: number,
): SnotelReading | null;
