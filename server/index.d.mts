/** Type surface for the pure helpers `server/index.mjs` exports for tests. */
export interface PlannedDeparture {
  minute: number;
  /** RFC3339 UTC instant, or null for "now" (Google reads a missing departureTime as now). */
  departureIso: string | null;
}
export function localToUtcIso(dateKey: string, minuteOfDay: number, timeZone: string): string;
export function planDepartureMinutes(
  gridMinutes: number[],
  dateKey: string,
  nowMs: number,
  timeZone: string,
): PlannedDeparture[];
/** Why Google Routes gave no usable route, reduced to Google's own enumerated codes. */
export interface RoutesFailure {
  kind: string;
  upstreamStatus: number | null;
  googleStatus: string | null;
  reason: string | null;
  /** Google's free text: for the server log only, never sent to a client. */
  message: string | null;
  /** Every detail Google sent (type, ErrorInfo domain and metadata, Help links): server log only. */
  details?: RoutesErrorDetail[];
}
export interface RoutesErrorDetail {
  type: string;
  reason?: string;
  domain?: string;
  metadata?: Record<string, string | undefined>;
  links?: string[];
  message?: string;
}
export function routesErrorDetails(details: unknown): RoutesErrorDetail[] | null;
export function classifyRoutesFailure(upstreamStatus: number, body: unknown): RoutesFailure;
export function publicRoutesFailure(failure: RoutesFailure): {
  error: string;
  upstream: { service: 'google-routes'; kind: string; status: number | null; googleStatus: string | null; reason: string | null };
};
export function redactForLog(text: unknown, secrets?: string[], limit?: number): string | null;
export function dominantFailure(failures: RoutesFailure[]): RoutesFailure;
export class RoutesUnavailableError extends Error {
  failure: RoutesFailure;
  constructor(failure: RoutesFailure);
}
/** A client-requested zone if it's one the dataset uses, else the server's default. */
export function resolveTimeZone(requested: unknown): string;
export function createPownowServer(): import('node:http').Server;
export function handleRequest(
  req: import('node:http').IncomingMessage & { body?: unknown },
  res: import('node:http').ServerResponse,
): Promise<void>;
export function readBody(req: import('node:http').IncomingMessage & { body?: unknown }): Promise<string>;
/** A few [lat, lon] points sampled from a GeoJSON geometry. */
export function samplePoints(geometry: unknown, max?: number): [number, number][];
/** A resort board normalized to counts — see the official resort feeds section of server/index.mjs. */
export interface ResortStatusPayload {
  feed: 'mtnpowder' | 'powdr' | 'aspen' | 'boyne' | 'vail' | 'alta' | 'loveland' | 'markup';
  resortName: string | null;
  lifts: { open: number; hold: number; scheduled: number; closed: number; unknown: number };
  trails: { open: number; total: number };
  acres: { open: number; total: number } | null;
  boardUpdatedAt: number | null;
}
export function liftWord(value: unknown): 'open' | 'hold' | 'scheduled' | 'closed' | 'unknown';
export function normalizeMtnPowder(payload: unknown): ResortStatusPayload | null;
export function normalizePowdr(lifts: unknown, trails: unknown): ResortStatusPayload | null;
export const MTNPOWDER_IDS: Set<string>;
export const POWDR_HOSTS: Record<string, string>;
export function normalizeLiftList(payload: unknown, feed: 'aspen' | 'boyne'): ResortStatusPayload | null;
export const ASPEN_MOUNTAINS: Set<string>;
export const BOYNE_RESORTS: Set<string>;
export function embeddedJson(html: string, pattern: RegExp): any;
export function parseVailPage(html: string): ResortStatusPayload | null;
export function parseAltaPage(html: string): ResortStatusPayload | null;
export function parseLovelandPage(html: string): ResortStatusPayload | null;
export const VAIL_PAGES: Record<string, string>;
export function parseMarkupPage(id: string, html: string): ResortStatusPayload | null;
export const MARKUP_PAGES: Record<string, { url: string }>;
export type { SnotelReading } from './snotel.mjs';
export function configureHistoryForTest(store: unknown): void;
export function handleHistoryCron(
  req: import('node:http').IncomingMessage,
  res: import('node:http').ServerResponse,
  options: { job: string; loadEngine: () => Promise<unknown>; apiBaseUrl: string },
): Promise<void>;
export function configureSnotelForTest(service: import('./snotel.mjs').SnotelService): void;
export interface RoutesConfig {
  serverless: boolean;
  runtimeEnv: string | null;
  databaseUrl: string;
  budget: { today: number; plan: number };
  attempts: { today: number; plan: number };
  nonbillable: Set<string>;
  concurrency: number;
  deadlineMs: number;
  opsToken: string;
}
export function routesConfigFromEnv(env?: Record<string, string | undefined>): RoutesConfig;
export function configureRoutesForTest(options: { config?: RoutesConfig; store?: import('./routesStore.mjs').RoutesStore }): void;
export function configureWeatherForTest(service: import('./weather.mjs').WeatherService): void;
export function corridorHistoryEnabled(env?: Record<string, string | undefined>): boolean;
export function nextCotripOffset(header: string | null | undefined): string | null;
export function normalizeTravelTimes(payload: unknown): { id: string; name: string; route: string; fromMarker: number; toMarker: number; minutes: number; updatedAt: string }[] | null;
export function parseNonbillableKinds(raw: unknown): Set<string>;
export function quotaDay(nowMs?: number): string;
export function nextQuotaResetMs(nowMs?: number): number;
export function breakerUntilMs(kind: string, nowMs?: number): number;
export function routesFailureStatus(failure: { kind: string }): number;
export const MAX_BATCH_ROUTES: number;
export interface TravelCurveRequest {
  origin: { lat: number; lon: number };
  destination: { lat: number; lon: number };
  direction: 'outbound' | 'return';
  timeZone?: string;
}
export interface LiveCurve {
  samples: { departure: number; durationMinutes: number; congestion: number }[];
  distanceMiles: number | null;
  truncatedToNow: boolean;
}
export function planTravelCurves(date: string, routes: TravelCurveRequest[], nowMs?: number): PlannedDeparture[][];
export function buildTravelCurves(
  date: string,
  routes: TravelCurveRequest[],
  options: { pool: 'today' | 'plan'; nowMs?: number },
): Promise<{ calls: number; pool: 'today' | 'plan'; curves: LiveCurve[] | null; failure: RoutesFailure | null }>;
export function buyGroups(
  pool: 'today' | 'plan',
  groups: { origin: { lat: number; lon: number }; destination: { lat: number; lon: number }; departureIso: string | null }[][],
  options?: { deadline?: number },
): Promise<{ granted: number; results: ({ sample?: unknown; failure?: { kind: string } })[][]; failure: { kind: string } | null }>;
export function isSupportedDestination(point: unknown): boolean;
export function isPlausibleOrigin(point: unknown): boolean;
export function roundOrigin(point: { lat: number; lon: number }): { lat: number; lon: number };
export function hasOpsAccess(req: { headers?: Record<string, unknown> }, token?: string): boolean;
export interface ChainControlPoint {
  route: string;
  name: string | null;
  district: number | null;
  lat: number;
  lon: number;
  status: string;
  description: string | null;
  updated: string | null;
}
export const CALTRANS_DISTRICTS: number[];
export function normalizeChainControl(record: unknown): ChainControlPoint | null;
export function buildChainControls(districts?: number[]): Promise<{ points: ChainControlPoint[]; districts: { ok: number[]; failed: number[] }; sourceTimestamp: string } | null>;
export interface UdotSegment {
  id: number | null;
  roadway: string;
  route: string;
  roadCondition: string | null;
  weatherCondition: string | null;
  restriction: string | null;
  updated: string | null;
  bounds: [number, number, number, number];
}
export function decodePolylinePoints(encoded: string): [number, number][];
export function udotRouteOf(roadwayName: unknown): string | null;
export function normalizeUdotSegment(record: unknown): UdotSegment | null;
export function buildUdotRoadConditions(): Promise<{ segments: UdotSegment[]; sourceTimestamp: string } | null>;
export const LIVE_CHECK_MAX: number;
export const LIVE_CHECK_COOLDOWN_MS: number;
export function riderLeaseName(ip: string, day?: string): string;
export interface LiveCheckRoute {
  origin: { lat: number; lon: number };
  destination: { lat: number; lon: number };
  /** Planned departure, minutes after midnight on the mountain's clock. */
  minute?: number;
  timeZone?: string;
}
export function liveCheckDeparture(route: LiveCheckRoute, nowMs?: number): string | null;
export function liveCheckAvailable(): Promise<boolean>;
export function buildLiveCheck(
  routes: LiveCheckRoute[],
  options?: { nowMs?: number },
): Promise<{ drives: ({ departure: string | null; durationMinutes: number; distanceMiles: number | null } | null)[] } | { failure: { kind: string } }>;
