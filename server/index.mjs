#!/usr/bin/env node
/**
 * POW NOW data proxy.
 *
 * The one server-side thing this project needs. It exists for three reasons,
 * all of them "a browser can't":
 *
 *   1. Hold secrets. Google Routes (traffic) and CDOT (road conditions) both
 *      need an API key, and a key in a static bundle belongs to whoever opens
 *      devtools. The keys live here and never appear in any response.
 *   2. Reach hosts that don't serve CORS. The NRCS SNOTEL API (measured
 *      snowpack) and CDOT's feed are server-to-server APIs.
 *   3. Keep the Google bill bounded. Every Google Routes call goes through one
 *      daily budget shared by every instance (see "the Google budget"); none of
 *      Google's drive times is cached, as Google's terms require. Public feeds
 *      that allow it (CDOT's statewide road feed, SNOTEL, resort lift pages)
 *      are cached briefly and shared.
 *
 * Deliberately framework-free (no Express; two dependencies, an HTML parser for resort pages and the Neon driver for the shared Google budget): a plain `node:http` router is
 * easier to audit for "does this leak a key anywhere" than a framework.
 *
 * It runs two ways from the same file:
 *   - as a long-lived process: `node server/index.mjs` (Render, a VPS, local dev)
 *   - as a Vercel serverless function: `api/[...path].mjs` imports
 *     `handleRequest` and hands it Vercel's request/response, which are the
 *     same Node objects. Deployed next to the static frontend, the proxy is
 *     same-origin and needs no CORS configuration at all.
 *
 * Caching, for the public feeds only: each warm instance keeps its own
 * in-memory cache, and when `KV_REST_API_URL` / `KV_REST_API_TOKEN` are set
 * (Vercel KV / Upstash Redis, REST) the cache is also written through to a
 * shared store so a cold instance starts warm. Their GET endpoints also send
 * `Cache-Control: s-maxage` so Vercel's CDN serves repeats. Google Routes
 * answers are never cached and travel only in POST responses, which no CDN
 * keeps.
 *
 * See .env.example for every variable this reads.
 */
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { parse as parseHtml } from 'node-html-parser';
import { neon } from '@neondatabase/serverless';
import { outlookOf, parsePointKey } from './openMeteo.mjs';
import { findPlaces, PLACE_QUERY_MAX } from './places.mjs';
import { createMemoryStore, createNeonStore } from './routesStore.mjs';
import { SUPPORTED_DESTINATIONS, SUPPORTED_WEATHER_POINTS } from './supported.mjs';
import { createHistoryStore, HISTORY_JOBS, historyAllowed, historyCaller, runHistoryJob } from './history.mjs';
import { INTERNAL_CALLER } from './internalFetch.mjs';
import { MARKUP_PAGES } from './markupPages.mjs';
import { createNeonSnotelFallback, createSnotelService, isTriplet, SNOTEL_BATCH_MAX, SNOTEL_ENDPOINT as NRCS_AWDB_ENDPOINT } from './snotel.mjs';
import { createNeonWeatherStore, createWeatherService } from './weather.mjs';

export { MARKUP_PAGES };

const PORT = Number(process.env.PORT ?? 8787);
const API_KEY = process.env.GOOGLE_ROUTES_API_KEY ?? '';
const COTRIP_API_KEY = process.env.COTRIP_API_KEY ?? '';
/** Public feeds only. Nothing from Google is ever cached (see "the Google budget"). */
const CACHE_TTL_MS = 15 * 60 * 1000;
const ROAD_CACHE_TTL_MS = Number(process.env.ROAD_CACHE_TTL_SECONDS ?? 300) * 1000;
/** CDOT republishes its travel times every couple of minutes; nothing is gained by asking more often. */
const TRAVEL_TIMES_CACHE_TTL_MS = 2 * 60 * 1000;
const SNOTEL_CACHE_TTL_MS = Number(process.env.SNOTEL_CACHE_TTL_SECONDS ?? 1800) * 1000;
/** Points one /api/weather request may ask for: every mountain's base and summit fit in two. */
const WEATHER_BATCH_MAX = 40;
/** How long the CDN may answer a repeat of an all-fresh weather request without asking this function. */
const WEATHER_CDN_SECONDS = 300;
const SUPPORTED_WEATHER_POINT_KEYS = {
  forecast: new Set(SUPPORTED_WEATHER_POINTS.forecast),
  point: new Set(SUPPORTED_WEATHER_POINTS.point),
  drive: new Set(SUPPORTED_WEATHER_POINTS.drive),
};
const TIME_ZONE = process.env.POWNOW_TIME_ZONE ?? process.env.SNOWNOW_TIME_ZONE ?? 'America/Denver';

/**
 * Which browser origins may call this. "*" (the default, for local dev)
 * answers anyone. In production set it to the deployed frontend, e.g.
 * "https://scottyfncodes.github.io" — several may be comma-separated. A
 * browser request from any other origin is refused before it costs a Google
 * call. Requests with no Origin header at all (curl, a health checker) are
 * still served; the per-IP rate limit below is what bounds those.
 */
const ALLOWED_ORIGINS = (process.env.CORS_ORIGIN ?? '*')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

/** Per-IP request budget: this many requests per minute, then 429. */
const RATE_LIMIT_PER_MINUTE = Number(process.env.RATE_LIMIT_PER_MINUTE ?? 90);
const PLACES_PER_MINUTE = 20;

const ROUTES_ENDPOINT = 'https://routes.googleapis.com/directions/v2:computeRoutes';
/** Asked only by `secondOpinion`, when Google refuses the key without saying why. */
const GEOCODING_ENDPOINT = 'https://maps.googleapis.com/maps/api/geocode/json';
const COTRIP_ENDPOINT = process.env.COTRIP_BASE_URL ?? 'https://data.cotrip.org/api/v1';
const SNOTEL_ENDPOINT = process.env.SNOTEL_BASE_URL ?? NRCS_AWDB_ENDPOINT;
const REQUEST_TIMEOUT_MS = 6000;

/* ------------------------------------------------------------------ cache */

/** Tier 1: in-memory, per process/instance. */
const cache = new Map();

/**
 * Tier 2 (optional): a shared Redis-compatible REST store — Vercel KV and
 * Upstash both speak this protocol — so serverless instances share one cache.
 * Spoken directly over fetch to stay dependency-free. Absent the env vars,
 * this tier is simply skipped.
 */
const KV_URL = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL ?? '';
const KV_TOKEN = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? '';
const KV_PREFIX = process.env.KV_PREFIX ?? 'pownow:';

async function kvCommand(command) {
  if (!KV_URL || !KV_TOKEN) return null;
  try {
    const response = await fetchWithTimeout(
      KV_URL,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
      },
      1500,
    );
    if (!response.ok) return null;
    const data = await response.json();
    return data && typeof data === 'object' && 'result' in data ? data.result : null;
  } catch {
    // A cache is never allowed to take a request down.
    return null;
  }
}

async function cacheGet(key) {
  const entry = cache.get(key);
  if (entry) {
    if (entry.expiresAt > Date.now()) return entry.value;
    cache.delete(key);
  }
  const raw = await kvCommand(['GET', KV_PREFIX + key]);
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.expiresAt > Date.now()) {
      cache.set(key, parsed);
      return parsed.value;
    }
  } catch {
    // Unreadable entry: treat as a miss.
  }
  return null;
}

async function cacheSet(key, value, ttlMs = CACHE_TTL_MS) {
  const entry = { value, expiresAt: Date.now() + ttlMs };
  cache.set(key, entry);
  await kvCommand(['SET', KV_PREFIX + key, JSON.stringify(entry), 'PX', String(ttlMs)]);
}

/**
 * In-flight de-duplication. Thirteen mountains on one NOW screen can ask for
 * the same corridor's curve within the same second; without this each one
 * would miss the cold cache and pay its own 20 Google calls. With it, the
 * first request does the work and the other twelve await the same promise.
 */
const inFlight = new Map();

async function cachedOrCompute(key, ttlMs, compute) {
  const hit = await cacheGet(key);
  if (hit) return hit;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const value = await compute();
      if (value !== null && value !== undefined) await cacheSet(key, value, ttlMs);
      return value;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}

/* ------------------------------------------------------------- rate limit */

/** Fixed-window per-IP counter: cheap, and enough to stop one client from draining the Google budget. */
const rateWindows = new Map();

function rateLimited(key, limit = RATE_LIMIT_PER_MINUTE) {
  const now = Date.now();
  const windowStart = Math.floor(now / 60_000) * 60_000;
  let entry = rateWindows.get(key);
  if (!entry || entry.windowStart !== windowStart) {
    entry = { windowStart, count: 0 };
    rateWindows.set(key, entry);
  }
  entry.count += 1;
  // Keep the map from growing forever under a slow trickle of new IPs.
  if (rateWindows.size > 5000) {
    for (const [key, value] of rateWindows) {
      if (value.windowStart !== windowStart) rateWindows.delete(key);
    }
  }
  return entry.count > limit;
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress ?? 'unknown';
}

/* ------------------------------------------------------------------- time */

/**
 * Local wall-clock parts for an instant in TIME_ZONE. Used both to convert a
 * requested local departure time to UTC and to know what "now" is on the
 * mountain's clock regardless of where this server runs.
 */
function localParts(instantMs, timeZone) {
  const rendered = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(instantMs));
  const parts = Object.fromEntries(rendered.map((p) => [p.type, p.value]));
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    minuteOfDay: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** Local wall-clock time (DST-aware) → an RFC3339 UTC instant Google Routes accepts. */
function localToUtcMs(dateKey, minuteOfDay, timeZone) {
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  const [year, month, day] = dateKey.split('-').map(Number);

  // Guess UTC = local, then correct by however far that guess's own rendered
  // local time is from the wall-clock time we actually wanted — two passes
  // converge because DST offsets are stable within a single day.
  let guessMs = Date.UTC(year, month - 1, day, hour, minute);
  for (let i = 0; i < 2; i += 1) {
    const rendered = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date(guessMs));
    const parts = Object.fromEntries(rendered.map((p) => [p.type, p.value]));
    const renderedMs = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
    );
    const wantedMs = Date.UTC(year, month - 1, day, hour, minute);
    guessMs += wantedMs - renderedMs;
  }
  return guessMs;
}

export function localToUtcIso(dateKey, minuteOfDay, timeZone) {
  return new Date(localToUtcMs(dateKey, minuteOfDay, timeZone)).toISOString();
}

/* ------------------------------------------------------------------- http */

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------------------------------------------- traffic */

/**
 * Why Google Routes did not give us a route, reduced to what is safe to say out
 * loud. A failure used to collapse into `null`, so "the key is restricted",
 * "billing is off", "over quota" and "no road between these points" all
 * surfaced as the same bare 502 with nothing in the logs to tell them apart.
 *
 * Only Google's own enumerated codes pass through (`PERMISSION_DENIED`,
 * `API_KEY_SERVICE_BLOCKED`...), and only if they look like one. Its free-text
 * message can carry a project number and is kept for the server log alone.
 */
const ROUTES_REASON_KINDS = {
  API_KEY_INVALID: 'key_invalid',
  API_KEY_SERVICE_BLOCKED: 'key_restricted',
  API_KEY_HTTP_REFERRER_BLOCKED: 'key_restricted',
  API_KEY_IP_ADDRESS_BLOCKED: 'key_restricted',
  API_KEY_ANDROID_APP_BLOCKED: 'key_restricted',
  API_KEY_IOS_APP_BLOCKED: 'key_restricted',
  SERVICE_DISABLED: 'api_not_enabled',
  BILLING_DISABLED: 'billing_disabled',
  RATE_LIMIT_EXCEEDED: 'quota_exceeded',
  RESOURCE_QUOTA_EXCEEDED: 'quota_exceeded',
  CONSUMER_SUSPENDED: 'project_suspended',
  CONSUMER_INVALID: 'project_invalid',
};

const ROUTES_FAILURE_TEXT = {
  key_invalid: 'Google rejected the Routes API key as invalid.',
  key_restricted: "The Routes API key's restrictions do not allow this request.",
  api_not_enabled: 'The Routes API is not enabled for the key\'s Google Cloud project.',
  billing_disabled: 'Billing is not enabled on the Google Cloud project behind the Routes API key.',
  quota_exceeded: 'The Google Routes quota is exhausted.',
  project_suspended: 'The Google Cloud project behind the Routes API key is suspended.',
  project_invalid: 'The Google Cloud project behind the Routes API key is not valid.',
  permission_denied: 'Google refused the Routes request.',
  bad_request: 'Google rejected the Routes request as malformed.',
  upstream_error: 'Google Routes had an error of its own.',
  timeout: 'Google Routes did not answer in time.',
  network: 'Google Routes could not be reached.',
  unreadable: 'Google Routes answered with something this proxy could not read.',
  no_route: 'Google Routes found no drivable route for this request.',
  daily_budget_reached: "Today's Google Routes budget is spent; live drive times come back when it resets at midnight Pacific.",
  budget_unverifiable: 'The Google Routes budget could not be checked, so no call was made.',
  incomplete: 'Google Routes was too slow to finish in time; nothing partial is used, so try again in a moment.',
};

const enumLike = (value) => (typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(value) ? value : null);

/**
 * Everything else Google put in `error.details`, for the server log only: each detail's type, an
 * ErrorInfo's domain and metadata (which names the service and the consumer project), Help links and
 * localized messages. A bare PERMISSION_DENIED says nothing on its own; these say whose permission.
 */
export function routesErrorDetails(details) {
  if (!Array.isArray(details) || details.length === 0) return null;
  const text = (value) => (typeof value === 'string' ? value.slice(0, 200) : undefined);
  return details.slice(0, 8).map((detail) => {
    const type = text(detail?.['@type'])?.split('/').pop() ?? 'unknown';
    const out = { type };
    if (detail?.reason !== undefined) out.reason = text(detail.reason);
    if (detail?.domain !== undefined) out.domain = text(detail.domain);
    if (detail?.metadata && typeof detail.metadata === 'object') {
      out.metadata = Object.fromEntries(Object.entries(detail.metadata).slice(0, 12).map(([key, value]) => [text(key), text(String(value))]));
    }
    if (Array.isArray(detail?.links)) out.links = detail.links.slice(0, 4).map((link) => text(link?.url)).filter(Boolean);
    if (detail?.message !== undefined) out.message = text(detail.message);
    return out;
  });
}

/** A Routes response that is not a usable route, as `{ kind, upstreamStatus, googleStatus, reason, message, details }`. */
export function classifyRoutesFailure(upstreamStatus, body) {
  const error = body && typeof body === 'object' ? body.error : null;
  const googleStatus = enumLike(error?.status);
  const details = Array.isArray(error?.details) ? error.details : [];
  const reason = enumLike(details.find((detail) => enumLike(detail?.reason))?.reason);
  const message = typeof error?.message === 'string' ? error.message : null;
  const fullDetails = routesErrorDetails(details);

  let kind = reason ? ROUTES_REASON_KINDS[reason] : undefined;
  if (!kind) {
    if (upstreamStatus === 429 || googleStatus === 'RESOURCE_EXHAUSTED') kind = 'quota_exceeded';
    else if (upstreamStatus === 400 && /api key not valid/i.test(message ?? '')) kind = 'key_invalid';
    else if (upstreamStatus === 400) kind = 'bad_request';
    else if (upstreamStatus === 401 || upstreamStatus === 403) kind = 'permission_denied';
    else if (upstreamStatus >= 500) kind = 'upstream_error';
    else if (upstreamStatus >= 200 && upstreamStatus < 300) kind = 'no_route';
    else kind = 'unreadable';
  }
  return { kind, upstreamStatus, googleStatus, reason, message, ...(fullDetails ? { details: fullDetails } : {}) };
}

/** What a client may be told about a Routes failure: codes and a fixed sentence, never Google's own text. */
/** Kinds that are this proxy's own spending limits, not Google refusing: answered 503, not 502. */
const OWN_LIMIT_KINDS = new Set(['daily_budget_reached', 'budget_unverifiable', 'incomplete']);

/** The HTTP status for a Routes failure: our own limit is 503 (try later), Google's refusal is 502. */
export const routesFailureStatus = (failure) => (OWN_LIMIT_KINDS.has(failure.kind) ? 503 : 502);

export function publicRoutesFailure(failure) {
  return {
    error: ROUTES_FAILURE_TEXT[failure.kind] ?? 'Google Routes returned no usable route.',
    upstream: {
      service: 'google-routes',
      kind: failure.kind,
      status: failure.upstreamStatus ?? null,
      googleStatus: failure.googleStatus ?? null,
      reason: failure.reason ?? null,
      // True when no call was made: an earlier refusal tripped the circuit breaker.
      circuitOpen: failure.circuitOpen === true,
      ...(failure.pool ? { pool: failure.pool } : {}),
    },
  };
}

/** Google's message for the server log, with anything shaped like a credential removed. */
export function redactForLog(text, secrets = [], limit = 400) {
  if (typeof text !== 'string') return null;
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join('[redacted]');
  return out.replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]').replace(/([?&]key=)[^&\s]+/gi, '$1[redacted]').slice(0, limit);
}

/** Thrown when no sampled departure produced a route; carries the commonest reason why. */
export class RoutesUnavailableError extends Error {
  constructor(failure) {
    super(ROUTES_FAILURE_TEXT[failure.kind] ?? 'Google Routes returned no usable route.');
    this.name = 'RoutesUnavailableError';
    this.failure = failure;
  }
}

/** The failure most of the samples hit, so one stray timeout does not hide that the key is blocked. */
export function dominantFailure(failures) {
  const counts = new Map();
  for (const failure of failures) counts.set(failure.kind, (counts.get(failure.kind) ?? 0) + 1);
  let best = null;
  for (const failure of failures) {
    if (!best || counts.get(failure.kind) > counts.get(best.kind)) best = failure;
  }
  return best ?? { kind: 'no_route', upstreamStatus: null, googleStatus: null, reason: null, message: null };
}

/** One line per failed curve or preview, so the function log says what Google actually answered. */
function logRoutesFailure(where, failure, sampled) {
  // Our own budget and a breaker already logged are not news on every request.
  if (OWN_LIMIT_KINDS.has(failure.kind) || failure.circuitOpen) return;
  console.warn(
    `[google-routes] ${where} failed: ` +
      JSON.stringify({
        kind: failure.kind,
        upstreamStatus: failure.upstreamStatus ?? null,
        googleStatus: failure.googleStatus ?? null,
        reason: failure.reason ?? null,
        sampled,
        message: redactForLog(failure.message, [API_KEY]),
        // Google's own details, as sent (server log only): `null` means Google sent none.
        details: failure.details ? redactForLog(JSON.stringify(failure.details), [API_KEY], 2000) : null,
      }),
  );
}

/**
 * One Google Routes call for one departure time. `departureIso` may be null,
 * which Google reads as "now". Resolves to `{ sample }` or `{ failure }` and
 * never throws: callers skip a failed point and keep its reason.
 */
async function requestRoute(origin, destination, departureIso, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  let response;
  try {
    response = await fetchWithTimeout(
      ROUTES_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': API_KEY,
          'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters',
        },
        body: JSON.stringify({
          origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lon } } },
          destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lon } } },
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
          ...(departureIso ? { departureTime: departureIso } : {}),
        }),
      },
      timeoutMs,
    );
  } catch (error) {
    const kind = error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'network';
    return { failure: { kind, upstreamStatus: null, googleStatus: null, reason: null, message: null } };
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON: classified below from the status alone.
  }
  if (!response.ok) return { failure: classifyRoutesFailure(response.status, data) };
  if (data === null) return { failure: { ...classifyRoutesFailure(response.status, null), kind: 'unreadable' } };

  const route = data.routes?.[0];
  // Google returns duration as e.g. "1234s".
  const seconds = route?.duration ? Number(String(route.duration).replace('s', '')) : NaN;
  if (!Number.isFinite(seconds)) return { failure: classifyRoutesFailure(response.status, data) };
  const distanceMeters = Number(route.distanceMeters);
  return {
    sample: {
      durationMinutes: Math.round(seconds / 60),
      distanceMiles: Number.isFinite(distanceMeters) ? distanceMeters / 1609.344 : null,
    },
  };
}

/* ------------------------------------------------------- the Google budget */

/*
 * Google Routes is billed per call and the project runs on a fixed daily
 * ceiling. Nothing Google returns is cached or shared: the Google Maps
 * Platform Terms of Service (3.2.3(b) "No Caching") allow caching only what
 * the Service Specific Terms permit, and for the Routes API (20.3) that is
 * latitude and longitude, not drive times. So every drive time the app shows
 * live was asked for by that request, and the work here is spending calls
 * well, not reusing them:
 *
 *   1. Two pools per Pacific day (Google resets quotas at midnight Pacific),
 *      shared by every instance through the store (routesStore.mjs):
 *        today  live curves for today's ranking (ROUTES_DAILY_BUDGET minus
 *               the plan pool).
 *        plan   live curves for another day picked in Plan (ROUTES_PLAN_BUDGET).
 *               Plan can never spend Today's pool.
 *      ROUTES_DAILY_BUDGET is this app's own ceiling, kept under the Google
 *      project's configured daily quota; it is not that quota.
 *   2. A request's calls are reserved at once, atomically, all or none. Each
 *      pool keeps two counts: `attempts` (every call sent, never given back,
 *      the hard stop on retries) and `used` (calls that may be billed, given
 *      back only for a call never sent or a refusal category listed in
 *      ROUTES_NONBILLABLE_KINDS, empty by default).
 *   3. At most ROUTES_CONCURRENCY calls in flight per instance, and none
 *      started too close to the request's deadline.
 *   4. A quota, billing, key or permission refusal opens a circuit breaker
 *      shared by every instance until midnight Pacific. A refusal midnight does
 *      not cure (key, billing, permission) is followed by a single recovery
 *      probe from one instance before traffic resumes.
 *   5. Without the shared store a serverless deployment makes no call at all
 *      (budget_unverifiable), and so does any store failure: the gate fails
 *      closed, never open. Preview deployments have no budget at all.
 */
const REFUSAL_KINDS = new Set([
  'quota_exceeded', 'key_invalid', 'key_restricted', 'api_not_enabled', 'billing_disabled', 'project_suspended', 'project_invalid', 'permission_denied',
]);
export const parseNonbillableKinds = (raw) =>
  new Set(String(raw ?? '').split(',').map((kind) => kind.trim()).filter((kind) => REFUSAL_KINDS.has(kind)));

/** The routing configuration, from the environment. Read once at start; tests pass their own. */
export function routesConfigFromEnv(env = process.env) {
  const serverless = Boolean(env.VERCEL);
  // Whose counters and breaker these are. A Vercel host that does not say which environment it is spends nothing.
  const runtimeEnv = env.VERCEL_ENV || (serverless ? null : 'development');
  const count = (name, fallback) => {
    const raw = env[name];
    const value = raw === undefined || raw === '' ? NaN : Number(raw);
    return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
  };
  // Preview spends the same Google project's quota as Production, so it gets none, whatever its variables say.
  const daily = runtimeEnv === 'preview' || runtimeEnv === null ? 0 : count('ROUTES_DAILY_BUDGET', 190);
  const plan = Math.min(daily, count('ROUTES_PLAN_BUDGET', 40));
  const today = daily - plan;
  // Sent-call ceilings sit a little above the spend budgets, so a refused call cannot crowd out a real one.
  const withMargin = (n) => (n === 0 ? 0 : n + Math.max(2, Math.ceil(n * 0.1)));
  return {
    serverless,
    runtimeEnv,
    databaseUrl: env.POWNOW_DATABASE_URL || env.DATABASE_URL || '',
    budget: { today, plan },
    attempts: { today: withMargin(today), plan: withMargin(plan) },
    nonbillable: parseNonbillableKinds(env.ROUTES_NONBILLABLE_KINDS),
    concurrency: Math.max(1, count('ROUTES_CONCURRENCY', 16)),
    deadlineMs: Math.max(1000, count('ROUTES_DEADLINE_MS', 25_000)),
    opsToken: env.POWNOW_OPS_TOKEN || '',
  };
}

let ROUTES = routesConfigFromEnv();
let routesStore = ROUTES.databaseUrl && ROUTES.runtimeEnv ? createNeonStore(ROUTES.databaseUrl, { scope: ROUTES.runtimeEnv }) : createMemoryStore();

/*
 * Shared weather (server/weather.mjs): one Open-Meteo fetch per forecast point per refresh window, for every
 * rider. Its copies live in this instance's memory and, with a database, in the `weather_cache` table every
 * instance shares. Weather is public data under CC BY 4.0, so unlike Google's it may be cached and shared.
 */
let weatherService = createWeatherService({
  store: ROUTES.databaseUrl ? createNeonWeatherStore(neon(ROUTES.databaseUrl)) : null,
  baseUrl: process.env.OPEN_METEO_BASE_URL || undefined,
});

/* The historical record (server/history.mjs): its own store over the same database, Production only. */
let historyStore = ROUTES.databaseUrl ? createHistoryStore(neon(ROUTES.databaseUrl)) : null;
const CRON_SECRET = process.env.CRON_SECRET || '';
/** Whether CDOT travel times may be stored. Exactly "true", so a stray value never turns recording on. */
export const corridorHistoryEnabled = (env = process.env) => env.CORRIDOR_HISTORY_ENABLED === 'true' && Boolean(env.COTRIP_API_KEY);
/** The code the record was made with: the deployed commit, or "local". */
const DEPLOYMENT = process.env.VERCEL_GIT_COMMIT_SHA ? `git:${process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 12)}` : 'local';

/** Tests swap in their own history store; production never calls this. */
export function configureHistoryForTest(store) {
  historyStore = store;
}

/** The latest run of each history job, for the ops health report. */
async function historyStatus() {
  if (!historyStore) return { recording: false, reason: 'No database configured.' };
  if (!historyAllowed(ROUTES)) return { recording: false, reason: 'Only Production records history.' };
  try {
    return { recording: true, latestRuns: await historyStore.latestRuns() };
  } catch (error) {
    return { recording: true, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * `GET /api/cron/<job>`: one history job (api/cron/[job].mjs). Vercel's scheduler sends
 * `Authorization: Bearer <CRON_SECRET>`; the ops token may run a job by hand. Answers 200 for an ok or
 * partial run and 502 for a failed one, so the cron dashboard shows failures as failures.
 */
export async function handleHistoryCron(req, res, { job, loadEngine, apiBaseUrl }) {
  const caller = historyCaller(req, { cronSecret: CRON_SECRET, opsToken: ROUTES.opsToken });
  if (!caller) {
    sendJson(req, res, 401, { error: 'Not authorized.' });
    return;
  }
  if (!historyAllowed(ROUTES)) {
    sendJson(req, res, 403, { error: 'Only Production records history: Preview shares its database.' });
    return;
  }
  if (!HISTORY_JOBS.includes(job)) {
    sendJson(req, res, 404, { error: `Unknown history job. Known: ${HISTORY_JOBS.join(', ')}.` });
    return;
  }
  // Off until the owner has confirmed CDOT's storage terms. An off job is not a failure, and touches nothing.
  if (job === 'corridor-times' && !corridorHistoryEnabled()) {
    sendJson(req, res, 200, { job, status: 'off', reason: 'CORRIDOR_HISTORY_ENABLED is not set to true.' });
    return;
  }
  if (!historyStore) {
    sendJson(req, res, 503, { error: 'No database configured.' });
    return;
  }
  let run;
  try {
    run = await runHistoryJob(job, {
      trigger: caller,
      deployment: DEPLOYMENT,
      store: historyStore,
      weather: weatherService,
      snotel: snotelService,
      travelTimes: readTravelTimes,
      loadEngine,
      apiBaseUrl,
    });
  } catch (error) {
    // Only the run's own bookkeeping row can fail this way: the database is unreachable.
    console.error(`[history] ${job}: could not start: ${error instanceof Error ? error.message : String(error)}`);
    sendJson(req, res, 503, { error: 'The history database is unreachable.' });
    return;
  }
  sendJson(req, res, run.status === 'failed' ? 502 : 200, run);
}

/** Tests swap in their own weather service; production never calls this. */
export function configureWeatherForTest(service) {
  weatherService = service;
}

/** Tests swap in their own configuration and store; production never calls this. */
export function configureRoutesForTest({ config, store }) {
  if (config) ROUTES = config;
  if (store) routesStore = store;
  breakerMemo = null;
}

const QUOTA_TIME_ZONE = 'America/Los_Angeles';
const MINUTE = 60_000;
/** A call is sent only with at least this long left before the request's deadline. */
const MIN_CALL_MS = 2_500;

/** The Pacific day a call is counted against: Google's quota day. */
export const quotaDay = (nowMs = Date.now()) => localParts(nowMs, QUOTA_TIME_ZONE).dateKey;

/** The instant Google's per-day quotas next reset: midnight Pacific. */
export function nextQuotaResetMs(nowMs = Date.now()) {
  const [year, month, day] = quotaDay(nowMs).split('-').map(Number);
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  return localToUtcMs(tomorrow, 0, QUOTA_TIME_ZONE);
}

/** Refusals that repeat on every call until something changes: worth stopping for. */
const BREAKER_KINDS = REFUSAL_KINDS;
/** Of those, the ones midnight does not cure: someone has to change the key, the API, billing or the project. */
const STANDING_REFUSALS = new Set([...BREAKER_KINDS].filter((kind) => kind !== 'quota_exceeded'));
const PROBE_LEASE_MS = 30 * MINUTE;
const PROBATION_MS = 7 * 24 * 60 * MINUTE;
const PROBATION_FLAG = '__probation';
const PROBE_FLAG = '__probe';
/** Tells one key from the next in the shared store without being one: a short one-way digest. */
const KEY_ID = createHash('sha256').update(API_KEY).digest('hex').slice(0, 12);

/** Until when a refusal stops every call: midnight Pacific (a few minutes after, for quota). */
export function breakerUntilMs(kind, nowMs = Date.now()) {
  return kind === 'quota_exceeded' ? nextQuotaResetMs(nowMs) + 5 * MINUTE : nextQuotaResetMs(nowMs);
}

const ownFailure = (kind, pool) => ({ kind, pool, upstreamStatus: null, googleStatus: null, reason: null, message: null });
const warnStore = (what, error) =>
  console.warn(`[google-routes] shared store ${what} failed: ${redactForLog(error instanceof Error ? error.message : String(error), [ROUTES.databaseUrl])}`);

/** This instance's copy of an open breaker (a refusal, not Google content), so it need not ask the store every time. */
let breakerMemo = null;

let googleActive = 0;
const googleQueue = [];
async function withGoogleSlot(run) {
  // A finished call hands its slot straight to the next one waiting, so the limit is exact.
  if (googleActive >= ROUTES.concurrency) await new Promise((resolve) => googleQueue.push(resolve));
  else googleActive += 1;
  try {
    return await run();
  } finally {
    const next = googleQueue.shift();
    if (next) next();
    else googleActive -= 1;
  }
}

/*
 * "The caller does not have permission", with no reason and no details, is all Google said of every call from
 * November 29, 2026 on. Two cheap questions with the same key narrow it down: is a plain route, without
 * traffic, refused too (then it is the key's project, not the traffic tier), and what does the older Geocoding
 * API say, which answers a refused key in a sentence that names the cause. Asked only when an unexplained refusal opens the breaker, so
 * at most about once a day, and only ever written to the server log.
 */
const SECOND_OPINION_MS = 4_000;
async function secondOpinion() {
  const said = async (run) => {
    try {
      return redactForLog(await run(), [API_KEY]);
    } catch (error) {
      return error instanceof Error && error.name === 'AbortError' ? 'timed out' : 'no answer';
    }
  };
  const [plainRoute, geocoding] = await Promise.all([
    said(async () => {
      const response = await fetchWithTimeout(
        ROUTES_ENDPOINT,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': API_KEY, 'X-Goog-FieldMask': 'routes.duration' },
          body: JSON.stringify({
            origin: { location: { latLng: { latitude: 39.74, longitude: -104.99 } } },
            destination: { location: { latLng: { latitude: 39.5, longitude: -106.15 } } },
            travelMode: 'DRIVE',
            routingPreference: 'TRAFFIC_UNAWARE',
          }),
        },
        SECOND_OPINION_MS,
      );
      const { error } = await response.json();
      return error ? `${response.status} ${error.status}: ${error.message}` : 'answered';
    }),
    said(async () => {
      const response = await fetchWithTimeout(`${GEOCODING_ENDPOINT}?latlng=39.74,-104.99&key=${encodeURIComponent(API_KEY)}`, {}, SECOND_OPINION_MS);
      const { status, error_message: message } = await response.json();
      return message ? `${status}: ${message}` : String(status);
    }),
  ]);
  console.warn(`[google-routes] second opinion: ${JSON.stringify({ plainRoute, geocoding })}`);
}

async function openBreaker() {
  if (breakerMemo && breakerMemo.until > Date.now()) return breakerMemo.failure;
  const shared = await routesStore.getBreaker();
  // A refused key says nothing about its replacement. Probation still allows the new one a single call to prove itself.
  if (shared && !(STANDING_REFUSALS.has(shared.failure.kind) && shared.keyId !== KEY_ID)) {
    breakerMemo = { until: shared.until, failure: shared.failure };
    return shared.failure;
  }
  return null;
}

async function tripBreaker(failure) {
  // Calls already in flight when the breaker opens come back with the same refusal: one trip is enough.
  if (breakerMemo && breakerMemo.until > Date.now() && breakerMemo.failure.kind === failure.kind) return;
  const until = breakerUntilMs(failure.kind);
  breakerMemo = { until, failure };
  console.warn(`[google-routes] circuit breaker open until ${new Date(until).toISOString()}: ${failure.kind}`);
  try {
    await routesStore.setBreaker(until, failure, KEY_ID);
    if (STANDING_REFUSALS.has(failure.kind)) await routesStore.setFlag(PROBATION_FLAG, { failure }, Date.now() + PROBATION_MS);
  } catch (error) {
    warnStore('breaker write', error);
  }
  if (failure.kind === 'permission_denied' && !failure.reason) await secondOpinion();
}

/** Whether a tap on "Check live traffic" could get an answer: false while Google is refusing us, or with nothing to spend. */
export async function liveCheckAvailable() {
  if (!API_KEY || ROUTES.budget.today === 0 || (ROUTES.serverless && !routesStore.shared)) return false;
  try {
    return (await openBreaker()) === null;
  } catch (error) {
    warnStore('breaker read', error);
    return false;
  }
}

/** Send these calls (reserved already), at most ROUTES_CONCURRENCY at once; returns results and what was not sent or refunded. */
async function sendCalls(items, pool, deadline) {
  let unsent = 0;
  let refunded = 0;
  const results = await Promise.all(
    items.map((item) =>
      withGoogleSlot(async () => {
        if (breakerMemo && breakerMemo.until > Date.now()) {
          unsent += 1;
          return { failure: { ...breakerMemo.failure, circuitOpen: true } };
        }
        const left = deadline - Date.now();
        if (left < MIN_CALL_MS) {
          unsent += 1;
          return { failure: ownFailure('incomplete', pool) };
        }
        const result = await requestRoute(item.origin, item.destination, item.departureIso, {
          timeoutMs: Math.min(REQUEST_TIMEOUT_MS, left),
        });
        if (result.sample) return result;
        if (ROUTES.nonbillable.has(result.failure.kind)) refunded += 1;
        if (BREAKER_KINDS.has(result.failure.kind)) await tripBreaker(result.failure);
        return result;
      }),
    ),
  );
  return { results, unsent, refunded };
}

/**
 * Buy as many of `groups` (in order) as the pool allows, all-or-nothing per group. Returns
 * `{ granted, results, failure }`: `results[g]` holds group g's `{ sample | failure }` per item, for the
 * first `granted` groups only. A ranking is one group, so it is bought whole or not at all.
 */
export async function buyGroups(pool, groups, { deadline = Date.now() + ROUTES.deadlineMs } = {}) {
  const none = (failure) => ({ granted: 0, results: [], failure });
  try {
    const blocked = await openBreaker();
    if (blocked) return none({ ...blocked, circuitOpen: true });
  } catch (error) {
    warnStore('breaker read', error);
    return none(ownFailure('budget_unverifiable', pool));
  }
  if (ROUTES.serverless && !routesStore.shared) return none(ownFailure('budget_unverifiable', pool));
  if ((ROUTES.budget[pool] ?? 0) === 0 || groups.length === 0) return none(ownFailure('daily_budget_reached', pool));

  let probation;
  try {
    probation = await routesStore.getFlag(PROBATION_FLAG);
  } catch (error) {
    warnStore('probation read', error);
    return none(ownFailure('budget_unverifiable', pool));
  }
  let maxGroups = groups.length;
  if (probation) {
    let lease;
    try {
      lease = await routesStore.acquireLease(PROBE_FLAG, PROBE_LEASE_MS);
    } catch (error) {
      warnStore('probe lease', error);
      return none(ownFailure('budget_unverifiable', pool));
    }
    if (!lease) return none({ ...probation.failure, circuitOpen: true });
    maxGroups = 1;
  }

  const day = quotaDay();
  const cost = (k) => groups.slice(0, k).reduce((n, group) => n + group.length, 0);
  const tries = [];
  for (let k = maxGroups; k >= 1; k -= 1) tries.push({ k });
  let granted = 0;
  for (const attempt of tries) {
    const n = cost(attempt.k);
    const limits = { spent: ROUTES.budget[pool], attempts: ROUTES.attempts[pool] };
    if (n > limits.spent || n > limits.attempts) continue;
    let reservation;
    try {
      reservation = await routesStore.reserve(day, pool, n, limits);
    } catch (error) {
      warnStore('budget', error);
      return none(ownFailure('budget_unverifiable', pool));
    }
    if (reservation.ok) {
      granted = attempt.k;
      console.info(`[google-routes] ${pool}: ${attempt.k} of ${groups.length} groups, ${n} calls, spent ${reservation.used}/${ROUTES.budget[pool]} for ${day} (Pacific)`);
      break;
    }
  }
  if (granted === 0) {
    if (probation) await routesStore.clearFlag(PROBE_FLAG).catch((error) => warnStore('probe release', error));
    return none(ownFailure('daily_budget_reached', pool));
  }

  const items = groups.slice(0, granted).flat();
  let sent;
  if (probation) {
    console.warn(`[google-routes] recovery probe: one call after ${probation.failure.kind}`);
    const first = await sendCalls(items.slice(0, 1), pool, deadline);
    if (!first.results[0].sample) {
      logRoutesFailure('recovery probe', first.results[0].failure, 1);
      await routesStore.settle(day, pool, { unsent: items.length - 1 + first.unsent, refund: first.refunded }).catch((error) => warnStore('budget settle', error));
      return none(first.results[0].failure);
    }
    console.info('[google-routes] recovery probe got a route: normal traffic resumes');
    await routesStore.clearFlag(PROBATION_FLAG).catch((error) => warnStore('probation clear', error));
    await routesStore.clearFlag(PROBE_FLAG).catch((error) => warnStore('probe clear', error));
    const rest = await sendCalls(items.slice(1), pool, deadline);
    sent = { results: [...first.results, ...rest.results], unsent: first.unsent + rest.unsent, refunded: first.refunded + rest.refunded };
  } else {
    sent = await sendCalls(items, pool, deadline);
  }
  if (sent.unsent > 0 || sent.refunded > 0) {
    await routesStore.settle(day, pool, { unsent: sent.unsent, refund: sent.refunded }).catch((error) => warnStore('budget settle', error));
  }
  const results = [];
  let offset = 0;
  for (const group of groups.slice(0, granted)) {
    results.push(sent.results.slice(offset, offset + group.length));
    offset += group.length;
  }
  return { granted, results, failure: null };
}

/** Today's budget, for the protected health report: per pool, what was spent, and the breaker. Never a secret. */
async function budgetStatus() {
  const day = quotaDay();
  const pools = {};
  for (const [pool, limit] of Object.entries(ROUTES.budget)) {
    let counts = null;
    try {
      counts = await routesStore.used(day, pool);
    } catch {
      // Reported as null: unknown, not zero.
    }
    pools[pool] = { limit, used: counts?.used ?? null, attemptLimit: ROUTES.attempts[pool], attempts: counts?.attempts ?? null };
  }
  let breaker = null;
  let probation = null;
  try {
    breaker = await openBreaker();
    probation = await routesStore.getFlag(PROBATION_FLAG);
  } catch {
    // Unknown: reported as null.
  }
  return {
    day,
    dailyBudget: ROUTES.budget.today + ROUTES.budget.plan,
    pools,
    scope: ROUTES.runtimeEnv,
    sharedStore: routesStore.shared,
    breakerOpenUntil: breaker && breakerMemo ? new Date(breakerMemo.until).toISOString() : null,
    recoveryProbeAfter: probation?.failure?.kind ?? null,
  };
}

/* ------------------------------------------------------- travel curves */

/*
 * The departure grids a live curve samples, on the mountain's own wall clock.
 * `travelAt` interpolates between them. A departure already past today is
 * dropped and replaced by one "leave now" sample (see planDepartureMinutes).
 */
const OUTBOUND_MINUTES = [240, 270, 300, 330, 360, 390, 420, 450, 480]; // 4:00–8:00
const RETURN_MINUTES = [630, 660, 690, 780, 810, 840, 870, 900, 960, 1020, 1080]; // 10:30–18:00
/** At most this many route-directions in one ranking's request. */
export const MAX_BATCH_ROUTES = 160;

/** A Google sample list for one direction, as the curve the client reads. */
function curveFromSamples(plan, results) {
  const floor = Math.min(...results.map((result) => result.sample.durationMinutes));
  const withDistance = results.find((result) => result.sample.distanceMiles !== null);
  return {
    samples: plan.map((p, i) => ({
      departure: p.minute,
      durationMinutes: results[i].sample.durationMinutes,
      // Congestion isn't a field Google returns; it's how far this sample sits above the fastest one sampled.
      congestion: Math.max(0, Math.min(1, Math.round(((results[i].sample.durationMinutes - floor) / floor) * 100) / 100)),
    })),
    distanceMiles: withDistance ? Math.round(withDistance.sample.distanceMiles * 10) / 10 : null,
    truncatedToNow: plan.some((p) => p.departureIso === null),
    roadCondition: null,
    incidents: [],
    sourceTimestamp: new Date().toISOString(),
  };
}

/** The Google calls one ranking needs: every departure of every route-direction. */
export function planTravelCurves(date, routes, nowMs = Date.now()) {
  return routes.map((route) =>
    planDepartureMinutes(route.direction === 'outbound' ? OUTBOUND_MINUTES : RETURN_MINUTES, date, nowMs, resolveTimeZone(route.timeZone)),
  );
}

/**
 * Live curves for one whole ranking, all or nothing. The client sends every
 * route-direction it is about to rank; the request costs the sum of their
 * departures, reserved at once. If the pool cannot cover all of it, no call is
 * made and every mountain is ranked without live traffic alike: a ranking
 * never compares a mountain with live drive times against one without. If any
 * call fails, no curve is returned, for the same reason.
 */
export async function buildTravelCurves(date, routes, { pool, nowMs = Date.now() } = {}) {
  const plans = planTravelCurves(date, routes, nowMs);
  const items = routes.flatMap((route, r) =>
    plans[r].map((p) => ({ origin: roundOrigin(route.origin), destination: route.destination, departureIso: p.departureIso })),
  );
  const bought = await buyGroups(pool, [items]);
  if (bought.granted === 0) return { calls: items.length, pool, curves: null, failure: bought.failure };
  const results = bought.results[0];
  const failures = results.filter((result) => !result.sample).map((result) => result.failure);
  if (failures.length > 0) {
    const failure = dominantFailure(failures);
    if (!OWN_LIMIT_KINDS.has(failure.kind)) logRoutesFailure(`travel curves (${date})`, failure, failures.length);
    return { calls: items.length, pool, curves: null, failure };
  }
  let offset = 0;
  const curves = plans.map((plan) => {
    const slice = results.slice(offset, offset + plan.length);
    offset += plan.length;
    return curveFromSamples(plan, slice);
  });
  return { calls: items.length, pool, curves, failure: null };
}

/* ------------------------------------------------------- where calls may go */

/**
 * Google calls may only end at one of the app's mountains (server/supported.mjs, generated from the
 * app's data and kept in sync by src/server/supported.test.ts), and start from a point in the
 * mountain West, rounded to about a kilometre. Anything else is refused before the budget or Google
 * is touched.
 */
const pointKey = (point) => `${point.lat.toFixed(4)},${point.lon.toFixed(4)}`;
const SUPPORTED_DESTINATION_KEYS = new Set(SUPPORTED_DESTINATIONS);
export const isSupportedDestination = (point) => isPoint(point) && SUPPORTED_DESTINATION_KEYS.has(pointKey(point));
/** The western US, generously: the four states this app covers and the drives into them. */
/* ------------------------------------------------------- live traffic check */

/*
 * "Check live traffic": a rider taps it, and only then is Google asked. One
 * leave-now Compute Routes call per contender (at most LIVE_CHECK_MAX), bought
 * from today's pool through buyGroups like any ranking: all or nothing, the
 * same breaker, the same fail-closed store, nothing on Preview. Nothing is
 * cached; the answer is sent `no-store` and forgotten.
 *
 * One check per rider per LIVE_CHECK_COOLDOWN_MS, held in the shared store
 * under a hash of the rider's IP and the Pacific day (never the IP itself),
 * so one person cannot spend the day's pool by tapping.
 *
 * A check may also run the other way, from a mountain home, at up to
 * LIVE_CHECK_MAX departures: now, and later ones Google can only predict.
 * Same calls, same price (TRAFFIC_AWARE is the Pro tier with or without a
 * departureTime), same pool and cooldown.
 */
export const LIVE_CHECK_MAX = 3;
export const LIVE_CHECK_COOLDOWN_MS = 3 * MINUTE;
const RIDER_LEASE_PREFIX = 'rider:';

/** The rider's cooldown lease name: a one-way hash, rotated daily. */
export function riderLeaseName(ip, day = quotaDay()) {
  return RIDER_LEASE_PREFIX + createHash('sha256').update(`${day}|${ip}`).digest('hex').slice(0, 24);
}

/**
 * When a checked drive leaves: today at the rider's planned departure (`minute`, on the mountain's
 * clock) if that is still ahead, so Google's answer compares with the plan's estimate; otherwise now.
 */
export function liveCheckDeparture(route, nowMs = Date.now()) {
  const zone = resolveTimeZone(route?.timeZone);
  const minute = Number(route?.minute);
  if (!Number.isInteger(minute) || minute < 0 || minute >= 24 * 60) return null;
  return planDepartureMinutes([minute], localParts(nowMs, zone).dateKey, nowMs, zone)[0].departureIso;
}

/**
 * Drive times for 1..LIVE_CHECK_MAX routes, each leaving at its planned departure or now:
 * `{ drives }` (null where Google gave none) or `{ failure }`.
 */
export async function buildLiveCheck(routes, { nowMs = Date.now() } = {}) {
  const items = routes.map((route) => ({
    // Whichever end is the mountain is exact; the rider's own end is rounded.
    ...(isSupportedDestination(route.destination)
      ? { origin: roundOrigin(route.origin), destination: route.destination }
      : { origin: route.origin, destination: roundOrigin(route.destination) }),
    departureIso: liveCheckDeparture(route, nowMs),
  }));
  const answer = await buyGroups('today', [items]);
  if (answer.granted === 0) return { failure: answer.failure };
  const results = answer.results[0];
  if (results.every((result) => !result.sample)) {
    const failure = dominantFailure(results.map((result) => result.failure));
    logRoutesFailure('live-check', failure, results.length);
    return { failure };
  }
  return {
    drives: results.map((result, i) =>
      result.sample
        ? {
            departure: items[i].departureIso,
            durationMinutes: result.sample.durationMinutes,
            distanceMiles: result.sample.distanceMiles === null ? null : Math.round(result.sample.distanceMiles * 10) / 10,
          }
        : null,
    ),
  };
}

export const isPlausibleOrigin = (point) => isPoint(point) && point.lat >= 30 && point.lat <= 46 && point.lon >= -125 && point.lon <= -100;
/** One of the app's drives: up to a mountain it covers, or home from one. */
export const isCheckableDrive = (route) =>
  (isPlausibleOrigin(route?.origin) && isSupportedDestination(route?.destination)) ||
  (isSupportedDestination(route?.origin) && isPlausibleOrigin(route?.destination));
/** A starting point to about a kilometre: a drive changes by a minute at most, and less location leaves the device's precision. */
export const roundOrigin = (point) => ({ lat: Math.round(point.lat * 100) / 100, lon: Math.round(point.lon * 100) / 100 });

/** The protected health report needs `Authorization: Bearer <POWNOW_OPS_TOKEN>`; without a configured token it is never shown. */
export function hasOpsAccess(req, token = ROUTES.opsToken) {
  if (!token) return false;
  const header = String(req.headers?.authorization ?? '');
  const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

/**
 * Which departure minutes to actually ask Google about.
 *
 * Google Routes refuses a TRAFFIC_AWARE request whose `departureTime` is in
 * the past, so a same-day request made at 9am used to lose every outbound
 * sample and report the whole curve unavailable. Past grid points are dropped
 * here instead, and when any were dropped a "now" sample (no departureTime,
 * which Google reads as right now) anchors the curve at the present — so a
 * 9am NOW request gets an honest curve that starts at 9am rather than
 * nothing at all. Future dates are untouched.
 */
export function planDepartureMinutes(gridMinutes, dateKey, nowMs, timeZone) {
  const local = localParts(nowMs, timeZone);
  if (dateKey !== local.dateKey) {
    // Not today: the whole grid is in the future (or the whole day is in the
    // past, in which case Google will refuse every point and the caller
    // reports unavailable — there is no honest curve for yesterday).
    return gridMinutes.map((minute) => ({ minute, departureIso: localToUtcIso(dateKey, minute, timeZone) }));
  }
  // A two-minute margin keeps a sample from going stale between here and Google.
  const cutoff = local.minuteOfDay + 2;
  const future = gridMinutes.filter((minute) => minute > cutoff);
  if (future.length === gridMinutes.length) {
    return future.map((minute) => ({ minute, departureIso: localToUtcIso(dateKey, minute, timeZone) }));
  }
  const nowMinute = Math.max(local.minuteOfDay, 1);
  return [
    { minute: nowMinute, departureIso: null },
    ...future.map((minute) => ({ minute, departureIso: localToUtcIso(dateKey, minute, timeZone) })),
  ];
}

/**
 * The zones a client may ask a travel curve to be built in. Every mountain in
 * the dataset runs on one of these two; anything else falls back to the
 * server's own TIME_ZONE rather than being trusted as-is.
 */
const ALLOWED_TIME_ZONES = new Set(['America/Denver', 'America/Los_Angeles']);

export const resolveTimeZone = (requested) =>
  typeof requested === 'string' && ALLOWED_TIME_ZONES.has(requested) ? requested : TIME_ZONE;

/* ----------------------------------------------------------- CDOT roads */

/**
 * CDOT's public data feed (data.cotrip.org, free registered key). Two GeoJSON
 * collections matter here: `roadConditions` (surface + chain/traction law
 * by segment) and `incidents` (closures, crashes). This normalizes both into
 * one flat list of road events the client can filter by highway and mile
 * marker. Field access is defensive throughout: an event this code doesn't
 * understand contributes nothing, and a feed whose envelope isn't a GeoJSON
 * FeatureCollection makes the whole call fail as 502 — never a false clear.
 */
function pickString(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return null;
}

function pickNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const value = Number(obj[key]);
    if (obj[key] !== undefined && obj[key] !== null && Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * A few [lat, lon] points from a GeoJSON geometry, so the client can place an
 * event on the map when it carries no mile markers (some incidents don't). GeoJSON order is [lon, lat]; this flips it and rounds, and keeps
 * at most `max` evenly spaced points — enough to test a segment against a
 * corridor's box, not a copy of the line.
 */
export function samplePoints(geometry, max = 5) {
  const flat = [];
  const visit = (value) => {
    if (!Array.isArray(value)) return;
    if (value.length >= 2 && typeof value[0] === 'number' && typeof value[1] === 'number') {
      const [lon, lat] = value;
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        flat.push([Math.round(lat * 1e4) / 1e4, Math.round(lon * 1e4) / 1e4]);
      }
      return;
    }
    for (const item of value) visit(item);
  };
  visit(geometry?.coordinates);
  if (flat.length <= max) return flat;
  const step = (flat.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => flat[Math.round(i * step)]);
}

function normalizeRoadConditionFeatures(payload) {
  const features = payload?.features;
  if (!Array.isArray(features)) return null;
  const events = [];
  for (const feature of features) {
    const props = feature?.properties ?? {};
    const routeName = pickString(props, ['routeName', 'route', 'nameId']);
    if (!routeName) continue;
    const conditions = Array.isArray(props.currentConditions) ? props.currentConditions : [props];
    for (const condition of conditions) {
      // The National Weather Service text CDOT carries beside its own operators' reports is a forecast, not a road report.
      if (condition?.sourceType === 'NDFD') continue;
      const description = pickString(condition, ['conditionDescription', 'description']) ?? '';
      const impacts = Array.isArray(condition?.additionalImpacts)
        ? condition.additionalImpacts.filter((v) => typeof v === 'string')
        : [];
      events.push({
        kind: 'condition',
        routeName,
        description,
        impacts,
        // A section names its ends `primaryMP` and `secondaryMP` (checked against the live feed 2026-12-30).
        startMarker: pickNumber(props, ['primaryMP', 'startMarker']),
        endMarker: pickNumber(props, ['secondaryMP', 'endMarker']),
        lastUpdated: isoFromMs(condition?.updateTime) ?? pickString(props, ['lastUpdated']),
        points: samplePoints(feature?.geometry),
      });
    }
  }
  return events;
}

const isoFromMs = (value) => (typeof value === 'number' && value > 0 ? new Date(value).toISOString() : null);

/**
 * CDOT's measured travel times (`destinations`): one record per roadside sign
 * route, "C-470 to Vail", in seconds. Kept only when it is one stretch of one
 * highway whose markers run the way its direction says: some records end on
 * another road ("Silverthorne to DIA", whose end marker is on Pena Boulevard),
 * and their markers would describe a stretch that does not exist.
 */
export function normalizeTravelTimes(payload) {
  const features = payload?.features;
  if (!Array.isArray(features)) return null;
  return features.flatMap((feature) => {
    const props = feature?.properties ?? {};
    const parts = Array.isArray(props.segmentParts) ? props.segmentParts : [];
    const part = parts[0];
    const route = pickString(part, ['route']);
    const fromMarker = pickNumber(part, ['startMarker']);
    const toMarker = pickNumber(part, ['endMarker']);
    const seconds = pickNumber(props, ['travelTime']);
    const id = pickString(props, ['id']);
    const name = pickString(props, ['name']);
    const updated = Date.parse(pickString(props, ['lastUpdated']) ?? '');
    if (parts.length !== 1 || !route || !id || !name || fromMarker === null || toMarker === null || !(seconds > 0) || !Number.isFinite(updated)) return [];
    const ascending = /[EN]$/.test(route);
    if (!/^I-\d+[EWNS]$/.test(route) || fromMarker === toMarker || toMarker > fromMarker !== ascending) return [];
    // "070W260 DEN/C-470 (VMS) to Vail" is CDOT's sign code, then its own name for the stretch.
    const plain = name.replace(/^\d{3}[A-Z]\d+\s+/, '').replace(/\s*\([^)]*\)/g, '').replace(/\bDEN\/(?=C-470)/, '').trim();
    return [{ id, name: plain, route, fromMarker, toMarker, minutes: Math.round(seconds / 60), updatedAt: new Date(updated).toISOString() }];
  });
}

async function buildTravelTimes() {
  const segments = normalizeTravelTimes(await fetchCotripFeed('destinations'));
  return segments && { segments, checkedAt: new Date().toISOString() };
}

const readTravelTimes = () => cachedOrCompute('cotrip:travel-times', TRAVEL_TIMES_CACHE_TTL_MS, buildTravelTimes);

function normalizeIncidentFeatures(payload) {
  const features = payload?.features;
  if (!Array.isArray(features)) return null;
  const events = [];
  for (const feature of features) {
    const props = feature?.properties ?? {};
    const routeName = pickString(props, ['routeName', 'route']);
    if (!routeName) continue;
    events.push({
      kind: 'incident',
      routeName,
      type: pickString(props, ['type', 'category', 'eventType']) ?? '',
      description: pickString(props, ['travelerInformationMessage', 'description', 'headline']) ?? '',
      direction: pickString(props, ['direction']),
      startMarker: pickNumber(props, ['startMarker']),
      endMarker: pickNumber(props, ['endMarker']),
      startTime: pickString(props, ['startTime', 'startDate']),
      lastUpdated: pickString(props, ['lastUpdated']),
      laneImpacts: Array.isArray(props.laneImpacts) ? props.laneImpacts : [],
      points: samplePoints(feature?.geometry),
    });
  }
  return events;
}

/** Statewide feeds run to two pages at most today; past this something has changed and the read is not trusted. */
const COTRIP_MAX_PAGES = 8;

/** The next page's offset. The live header is a Python bytes literal, `b'...'`, and `None` on the last page. */
export function nextCotripOffset(header) {
  const value = (header ?? '').trim().replace(/^b'(.*)'$/s, '$1');
  return value && value !== 'None' ? value : null;
}

/**
 * One CDOT collection, whole. The feed answers 100 records at a time however
 * many are asked for (roadConditions had 198 sections on 2026-12-30, Berthoud
 * Pass and Floyd Hill among the last 98), so every page is followed, and a page
 * that fails fails the read: part of the state's roads must never pass for all of it.
 */
async function fetchCotripFeed(name) {
  const features = [];
  let offset = null;
  for (let page = 0; page < COTRIP_MAX_PAGES; page += 1) {
    const url = new URL(`${COTRIP_ENDPOINT}/${name}`);
    url.searchParams.set('apiKey', COTRIP_API_KEY);
    if (offset) url.searchParams.set('offset', offset);
    const response = await fetchWithTimeout(url.href, { headers: { Accept: 'application/json' } }, REQUEST_TIMEOUT_MS);
    if (!response.ok) throw new Error(`CDOT ${name} returned ${response.status}`);
    const payload = await response.json();
    if (!Array.isArray(payload?.features)) return payload;
    features.push(...payload.features);
    offset = nextCotripOffset(response.headers?.get?.('next-offset'));
    if (!offset) return { ...payload, features };
  }
  throw new Error(`CDOT ${name} ran past ${COTRIP_MAX_PAGES} pages`);
}

/* ------------------------------------------------- Caltrans chain controls */

/*
 * Caltrans publishes the status of every chain-control point on the State
 * Highway Network through its Commercial Wholesale Web Portal (CWWP2), one
 * file per district, refreshed about once a minute. Its documentation says
 * the files "are available for integration into your application" and "There
 * is no charge for the use of this data", under the Caltrans Conditions of
 * Use (public domain unless otherwise indicated). Only the districts with ski
 * approaches are fetched: 2 (Shasta), 3 (Tahoe, I-80, US-50), 6 (Fresno,
 * Madera), 7 (Angeles), 8 (San Bernardino), 9 (Eastern Sierra), 10 (Sierra
 * passes). A district that fails is reported as such and the rest still serve.
 */
const CALTRANS_ENDPOINT = process.env.CALTRANS_BASE_URL ?? 'https://cwwp2.dot.ca.gov/data';
export const CALTRANS_DISTRICTS = [2, 3, 6, 7, 8, 9, 10];
/** The status codes Caltrans documents (cwwp2.dot.ca.gov/documentation/cc/cc-chart.htm), plus ROAD CLOSED. */
const CHAIN_CONTROL_CODES = new Set(['R-0', 'R-1', 'R-1 MODIFIED', 'R-2', 'R-3', 'ESC', 'TH', 'TS', 'TTA', 'TTS', 'TTSD', 'VM', 'HT', 'ROAD CLOSED']);

/** One chain-control point, or null for a record this code does not understand. */
export function normalizeChainControl(record) {
  const cc = record?.cc;
  const location = cc?.location;
  const status = cc?.statusData;
  if (!location || !status || cc.inService !== 'true') return null;
  const lat = Number(location.latitude);
  const lon = Number(location.longitude);
  const code = typeof status.status === 'string' ? status.status.trim() : '';
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !CHAIN_CONTROL_CODES.has(code) || typeof location.route !== 'string') return null;
  const stamp = status.statusTimestamp;
  const [hour, minute] = String(stamp?.statusTime ?? '').split(':').map(Number);
  const updated =
    /^\d{4}-\d{2}-\d{2}$/.test(String(stamp?.statusDate ?? '')) && Number.isFinite(hour) && Number.isFinite(minute)
      ? localToUtcIso(stamp.statusDate, hour * 60 + minute, 'America/Los_Angeles')
      : null;
  return {
    route: location.route.trim(),
    name: typeof location.locationName === 'string' ? location.locationName.replace(/[_\s]+$/g, '').replace(/(\s_)+/g, '').trim() : null,
    district: Number(location.district) || null,
    lat,
    lon,
    status: code,
    description: typeof status.statusDescription === 'string' ? status.statusDescription.trim() : null,
    updated,
  };
}

async function fetchChainControlDistrict(district) {
  const padded = String(district).padStart(2, '0');
  const response = await fetchWithTimeout(`${CALTRANS_ENDPOINT}/d${district}/cc/ccStatusD${padded}.json`, { headers: { Accept: 'application/json' } }, REQUEST_TIMEOUT_MS);
  if (!response.ok) throw new Error(`Caltrans district ${district} returned ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.data)) throw new Error(`Caltrans district ${district} returned an unrecognized shape`);
  return payload.data.map(normalizeChainControl).filter(Boolean);
}

export async function buildChainControls(districts = CALTRANS_DISTRICTS) {
  const settled = await Promise.allSettled(districts.map(fetchChainControlDistrict));
  const ok = [];
  const failed = [];
  const points = [];
  settled.forEach((result, i) => {
    if (result.status === 'fulfilled') {
      ok.push(districts[i]);
      points.push(...result.value);
    } else {
      failed.push(districts[i]);
    }
  });
  if (ok.length === 0) return null;
  return { points, districts: { ok, failed }, sourceTimestamp: new Date().toISOString() };
}

/* ------------------------------------------------------ UDOT road conditions */

/*
 * UDOT Traffic's Developer API (udottraffic.utah.gov/developers/doc): current
 * road conditions per segment, with a Restriction field. Access needs a
 * registered account and a free Developer API key, sent as the `key` query
 * parameter. Published limit: "Throttling is enabled. Ten calls every 60
 * seconds." This proxy makes one call per ROAD_CACHE_TTL (5 minutes, shared
 * through Vercel KV when set) and serves every rider from that copy.
 *
 * UDOT's disclaimer: traveler information is "provided by UDOT as a public
 * service ... accuracy or timeliness cannot be guaranteed", so riders see it
 * attributed to UDOT, with UDOT's own words and a link to udottraffic.utah.gov.
 *
 * Each segment is cut down to what matching needs: its route (I-80, SR-210),
 * UDOT's own words, when UDOT updated it, and the bounds of its polyline. The
 * key never leaves this file: errors name the status, never the URL.
 */
const UDOT_API_KEY = process.env.UDOT_API_KEY ?? '';
const UDOT_ENDPOINT = process.env.UDOT_BASE_URL ?? 'https://www.udottraffic.utah.gov/api/v3/get/roadconditions';

/** Google's polyline algorithm, which UDOT's EncodedPolyline uses. Returns [lat, lon] pairs. */
export function decodePolylinePoints(encoded) {
  const points = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      if (index >= encoded.length) return null;
      byte = encoded.charCodeAt(index) - 63;
      index += 1;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    const dLat = next();
    const dLon = next();
    if (dLat === null || dLon === null) break;
    lat += dLat;
    lon += dLon;
    points.push([lat / 1e5, lon / 1e5]);
  }
  return points;
}

/** "SR-210", "I-80", "US-189" from a UDOT roadway name, or null. UDOT also writes state routes as "U-210". */
export function udotRouteOf(roadwayName) {
  const match = /\b(I|US|SR|U)[- ]?(\d{1,3})\b/i.exec(String(roadwayName ?? ''));
  if (!match) return null;
  const prefix = match[1].toUpperCase();
  return `${prefix === 'U' ? 'SR' : prefix}-${Number(match[2])}`;
}

const cleanUdotText = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && !/^(none|n\/a|null|-)$/i.test(text) ? text : null;
};

/** One UDOT segment, or null for a record this code does not understand. */
export function normalizeUdotSegment(record) {
  if (!record || typeof record !== 'object' || typeof record.RoadwayName !== 'string') return null;
  const route = udotRouteOf(record.RoadwayName);
  const encoded = (Array.isArray(record.EncodedPolyline) ? record.EncodedPolyline : [record.EncodedPolyline]).filter(
    (part) => typeof part === 'string' && part.length > 0,
  );
  const points = encoded.flatMap(decodePolylinePoints).filter(
    ([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon) && lat > 36 && lat < 42.5 && lon > -114.5 && lon < -108.5,
  );
  if (!route || points.length === 0) return null;
  const lats = points.map(([lat]) => lat);
  const lons = points.map(([, lon]) => lon);
  const updated = Number(record.LastUpdated);
  return {
    id: Number(record.Id) || null,
    roadway: record.RoadwayName.trim(),
    route,
    roadCondition: cleanUdotText(record.RoadCondition),
    weatherCondition: cleanUdotText(record.WeatherCondition),
    restriction: cleanUdotText(record.Restriction),
    updated: Number.isFinite(updated) && updated > 0 ? new Date(updated * 1000).toISOString() : null,
    // [south, north, west, east], rounded: enough to place a segment, nothing more.
    bounds: [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)].map((v) => Math.round(v * 1e4) / 1e4),
  };
}

export async function buildUdotRoadConditions() {
  const url = `${UDOT_ENDPOINT}?key=${encodeURIComponent(UDOT_API_KEY)}&format=json`;
  const response = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, REQUEST_TIMEOUT_MS);
  if (!response.ok) throw new Error(`UDOT road conditions returned ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload)) return null;
  return { segments: payload.map(normalizeUdotSegment).filter(Boolean), sourceTimestamp: new Date().toISOString() };
}

async function buildRoadEvents() {
  const [conditionsPayload, incidentsPayload] = await Promise.all([
    fetchCotripFeed('roadConditions'),
    fetchCotripFeed('incidents'),
  ]);
  const conditions = normalizeRoadConditionFeatures(conditionsPayload);
  const incidents = normalizeIncidentFeatures(incidentsPayload);
  if (conditions === null && incidents === null) return null;
  return {
    events: [...(conditions ?? []), ...(incidents ?? [])],
    feeds: { roadConditions: conditions !== null, incidents: incidents !== null },
    sourceTimestamp: new Date().toISOString(),
  };
}

/* ----------------------------------------------------------------- SNOTEL */

/** NRCS AWDB, behind one shared service (server/snotel.mjs): metadata kept a day, last good copy kept 12 hours. */
// When NRCS fails, each station falls back to the newest reading the history job stored (read-only here).
let snotelService = createSnotelService({
  baseUrl: SNOTEL_ENDPOINT,
  fallback: ROUTES.databaseUrl ? createNeonSnotelFallback(neon(ROUTES.databaseUrl)) : null,
});

/** Tests swap in a service with a fake upstream. */
export function configureSnotelForTest(service) {
  snotelService = service;
}

/**
 * One shared answer per station set: the in-memory/KV cache for fresh copies,
 * the service's own last-good copy when NRCS fails. A stale copy is never put
 * back into the shared cache, so the next request tries NRCS again.
 */
async function snotelReadings(stations, days) {
  const key = `snotel-batch:${stations.join(',')}:${days}`;
  const hit = await cacheGet(key);
  if (hit) return { readings: hit, stale: false };
  const pending = inFlight.get(key);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const answer = await snotelService.readings(stations, days);
      if (!answer.stale) await cacheSet(key, answer.readings, SNOTEL_CACHE_TTL_MS);
      return answer;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}

/* ------------------------------------------------- official resort feeds */

/**
 * Two resort-operated JSON feeds, both checked against the live endpoints on
 * 2026-10-31 (neither sends CORS headers, so the browser can't call them):
 *
 *   - MtnPowder (`mtnpowder.com/feed?resortId=N`), the conditions platform
 *     behind Alterra's resorts and Arapahoe Basin. Per-lift and per-trail
 *     status plus the snow report's own update time. Its top-level
 *     `OperatingStatus` is not trustworthy (A-Basin read "Closed" with a
 *     lift spinning; a summer-only resort read "Open" in October), so it is
 *     ignored and the lift and trail lists are counted instead.
 *   - POWDR's day-of-report API (`api.<resort>.com/api/v1/dor/drupal/...`),
 *     behind Copper, Eldora and Snowbird. Lift and trail arrays with status.
 *
 * Later, Aspen Snowmass's own lift feed and Boyne's (Brighton), both plain
 * lift lists, also checked live.
 *
 * Only the ids and hosts below are reachable through this endpoint, so it is
 * not an open proxy. The response is normalized to counts; a feed this code
 * doesn't understand is a 502, never a guessed "closed".
 */
export const MTNPOWDER_IDS = new Set(['5', '6', '49', '57', '58', '59', '60', '61', '65', '93', '173']);
export const POWDR_HOSTS = {
  copper: 'api.coppercolorado.com',
  eldora: 'api.eldora.com',
  snowbird: 'api.snowbird.com',
  // Found via Liftie's resort list, checked live 2026-10-31.
  boreal: 'api.rideboreal.com',
  'soda-springs': 'api.skisodasprings.com',
};
/** Aspen Snowmass's own lift feed, one per mountain. Checked live 2026-10-31. */
export const ASPEN_MOUNTAINS = new Set(['AspenMountain', 'AspenHighlands', 'Snowmass', 'Buttermilk']);
/** Boyne's resort feed API (no key). `br` is Brighton. Checked live 2026-10-31. */
export const BOYNE_RESORTS = new Set(['br']);
const RESORT_FEED_CACHE_TTL_MS = Number(process.env.RESORT_FEED_CACHE_TTL_SECONDS ?? 300) * 1000;

/** Feed status words → the four this app counts. Anything else is "unknown". */
export function liftWord(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return 'unknown';
  if (/^open/.test(text)) return 'open';
  if (/hold|delay/.test(text)) return 'hold';
  if (/schedul|expected|projected|planned|anticipated|pending/.test(text)) return 'scheduled';
  if (/clos/.test(text)) return 'closed';
  return 'unknown';
}

function tally(items, statusOf) {
  const counts = { open: 0, hold: 0, scheduled: 0, closed: 0, unknown: 0 };
  for (const item of items) counts[liftWord(statusOf(item))] += 1;
  return counts;
}

/** ISO string or epoch seconds/ms → epoch ms, or null. */
function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value === 'string' && value.trim()) {
    // MtnPowder writes offsets without a colon ("-0600"), which Date parses.
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

const latest = (values) => {
  const list = values.filter((value) => value !== null);
  return list.length ? Math.max(...list) : null;
};

export function normalizeMtnPowder(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.MountainAreas)) return null;
  const lifts = payload.MountainAreas.flatMap((area) => (Array.isArray(area?.Lifts) ? area.Lifts : []));
  const trails = payload.MountainAreas.flatMap((area) => (Array.isArray(area?.Trails) ? area.Trails : []));
  if (lifts.length === 0) return null;
  const liftCounts = tally(lifts, (lift) => lift?.StatusEnglish ?? lift?.Status);
  if (liftCounts.unknown > lifts.length * 0.4) return null;
  const trailCounts = tally(trails, (trail) => trail?.StatusEnglish ?? trail?.Status);
  const report = payload.SnowReport ?? {};
  const acresOpen = Number(report.OpenTerrainAcres);
  const acresTotal = Number(report.TotalTerrainAcres);
  return {
    feed: 'mtnpowder',
    resortName: typeof payload.Name === 'string' ? payload.Name : null,
    lifts: liftCounts,
    trails: { open: trailCounts.open, total: trails.length },
    acres: Number.isFinite(acresOpen) && Number.isFinite(acresTotal) && acresTotal > 0 ? { open: acresOpen, total: acresTotal } : null,
    // The board is as fresh as its newest stamp: the snow report or any lift change.
    boardUpdatedAt: latest([toMs(report.LastUpdate), ...lifts.map((lift) => toMs(lift?.UpdateDate))]),
  };
}

export function normalizePowdr(liftsPayload, trailsPayload) {
  if (!Array.isArray(liftsPayload)) return null;
  const inWinter = (item) => item && (item.season === 'winter' || item.season === 'all' || item.season === undefined);
  const lifts = liftsPayload.filter(inWinter);
  if (lifts.length === 0) return null;
  const liftCounts = tally(lifts, (lift) => lift.status);
  if (liftCounts.unknown > lifts.length * 0.4) return null;
  const trails = Array.isArray(trailsPayload)
    ? trailsPayload.filter((trail) => inWinter(trail) && trail.type === 'alpine_trail' && trail.include !== false)
    : [];
  const trailCounts = tally(trails, (trail) => trail.status);
  return {
    feed: 'powdr',
    resortName: null,
    lifts: liftCounts,
    trails: { open: trailCounts.open, total: trails.length },
    acres: null,
    boardUpdatedAt: latest([...lifts, ...trails].map((item) => toMs(item.updated))),
  };
}

/**
 * A plain list of lifts with a status word each: Aspen Snowmass
 * (`{ liftStatuses: [{ liftName, status }] }`) and Boyne (`[{ name, status }]`).
 * Neither reports runs or an update time, so `trails` is empty and
 * `boardUpdatedAt` is null; the client then uses the lift share for terrain.
 */
export function normalizeLiftList(payload, feed) {
  const lifts = Array.isArray(payload) ? payload : Array.isArray(payload?.liftStatuses) ? payload.liftStatuses : null;
  if (!lifts || lifts.length === 0) return null;
  const counts = tally(lifts, (lift) => lift?.status);
  if (counts.unknown > lifts.length * 0.4) return null;
  return {
    feed,
    resortName: null,
    lifts: counts,
    trails: { open: 0, total: 0 },
    acres: null,
    boardUpdatedAt: toMs(payload?.lastUpdated),
  };
}

/* --------------------------------------------------- resort status pages */

/**
 * Resorts that publish lift status only on a web page. Each was checked on
 * 2026-10-31: robots.txt allows the page, it serves normally to a server,
 * and the data parses. We identify ourselves in the User-Agent, never try to
 * get past a block, and cache each page (see RESORT_PAGE_CACHE_TTL_MS) so a
 * resort sees one request per window however many people use the app.
 *
 *  - Vail Resorts embed `FR.TerrainStatusFeed = {...}`, strict JSON, in the page.
 *  - Alta embeds `window.Alta = {...}`, strict JSON, with an `operations`
 *    summary of lifts and runs open.
 *  - Loveland renders a TablePress table per lift, titled "Lift 2 - CLOSED".
 */
export const VAIL_PAGES = {
  vail: 'https://www.vail.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
  beavercreek: 'https://www.beavercreek.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
  breckenridge: 'https://www.breckenridge.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
  keystone: 'https://www.keystoneresort.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
  crestedbutte: 'https://www.skicb.com/the-mountain/mountain-conditions/lift-and-terrain-status.aspx',
  parkcity: 'https://www.parkcitymountain.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
  heavenly: 'https://www.skiheavenly.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
  northstar: 'https://www.northstarcalifornia.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
  kirkwood: 'https://www.kirkwood.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
};
const ALTA_PAGE = 'https://www.alta.com/lift-terrain-status';
const LOVELAND_PAGE = 'https://skiloveland.com/trail-lift-report/';
const SCRAPER_UA = 'POW NOW lift status (+https://snownow.vercel.app)';
/** Pages are heavier than feeds and change on the order of minutes; ten is plenty. */
const RESORT_PAGE_CACHE_TTL_MS = Number(process.env.RESORT_PAGE_CACHE_TTL_SECONDS ?? 600) * 1000;

/**
 * The JSON object that begins at the first `{` matched by `pattern`, found by
 * brace matching (string contents respected) and parsed as JSON. Never
 * evaluated as code: a page that isn't strict JSON there returns null.
 */
export function embeddedJson(html, pattern) {
  const match = pattern.exec(html);
  if (!match) return null;
  const start = html.indexOf('{', match.index);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i += 1) {
    const c = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Vail Resorts' numeric lift status, as their own page script uses it. */
const VAIL_STATUS = ['closed', 'open', 'hold', 'scheduled'];

export function parseVailPage(html) {
  const feed = embeddedJson(html, /TerrainStatusFeed\s*=\s*\{/);
  if (!feed || typeof feed !== 'object' || !Array.isArray(feed.GroomingAreas)) return null;
  const areaLifts = feed.GroomingAreas.flatMap((area) => (Array.isArray(area?.Lifts) ? area.Lifts : []));
  const lifts = Array.isArray(feed.Lifts) && feed.Lifts.length > 0 ? feed.Lifts : areaLifts;
  const trails = feed.GroomingAreas.flatMap((area) => (Array.isArray(area?.Trails) ? area.Trails : []));
  // Before a season's board is built the lists are simply empty: report zero
  // lifts (the client reads that as "no lifts listed"), not a guessed closed.
  const counts = tally(lifts, (lift) => VAIL_STATUS[lift?.Status] ?? 'unknown');
  if (lifts.length > 0 && counts.unknown > lifts.length * 0.4) return null;
  return {
    feed: 'vail',
    resortName: null,
    lifts: counts,
    trails: { open: trails.filter((trail) => trail?.IsOpen === true).length, total: trails.length },
    acres: null,
    boardUpdatedAt: null,
  };
}

export function parseAltaPage(html) {
  const data = embeddedJson(html, /window\.Alta\s*=\s*\{/);
  const lifts = data?.liftStatus?.lifts;
  if (!Array.isArray(lifts) || lifts.length === 0) return null;
  const open = lifts.filter((lift) => lift?.open === true).length;
  const runs = data?.operations?.runs;
  const runsOk = runs && Number.isFinite(runs.open) && Number.isFinite(runs.total) && runs.total > 0;
  return {
    feed: 'alta',
    resortName: 'Alta',
    lifts: { open, hold: 0, scheduled: 0, closed: lifts.length - open, unknown: 0 },
    trails: runsOk ? { open: runs.open, total: runs.total } : { open: 0, total: 0 },
    acres: null,
    boardUpdatedAt: null,
  };
}

export function parseLovelandPage(html) {
  const titles = [...html.matchAll(/tablepress-table-name[^>]*>([^<]*)</g)].map((m) => m[1].trim()).filter(Boolean);
  if (titles.length === 0) return null;
  const counts = tally(titles, (title) => title.split(/\s+-\s+/).pop());
  if (counts.unknown > titles.length * 0.4) return null;
  return {
    feed: 'loveland',
    resortName: 'Loveland',
    lifts: counts,
    trails: { open: 0, total: 0 },
    acres: null,
    boardUpdatedAt: null,
  };
}

/** Counts [name, status] rows; null when there are none, or too many status words this code doesn't know. */
export function liftsFromRows(rows, feed) {
  const named = rows.filter(([name]) => name);
  if (named.length === 0) return null;
  const counts = tally(named, ([, status]) => status);
  if (counts.unknown > named.length * 0.4) return null;
  return { feed, resortName: null, lifts: counts, trails: { open: 0, total: 0 }, acres: null, boardUpdatedAt: null };
}

export function parseMarkupPage(id, html) {
  const page = MARKUP_PAGES[id];
  if (!page) return null;
  try {
    // Scripts and styles are dropped, so only words a visitor could read are ever matched.
    const root = page.json ? JSON.parse(html) : parseHtml(html, { blockTextElements: { script: false, style: false } });
    const report = liftsFromRows(page.rows(root), 'markup');
    return report && { ...report, trails: page.trails?.(root) ?? report.trails, boardUpdatedAt: page.updatedAt?.(root) ?? null };
  } catch {
    return null;
  }
}

async function fetchPageOrThrow(url, form = null) {
  const response = await fetchWithTimeout(
    url,
    { headers: { Accept: 'text/html, application/json', 'User-Agent': SCRAPER_UA }, ...(form && { method: 'POST', body: new URLSearchParams(form) }) },
    12000,
  );
  if (!response.ok) throw new Error(`${new URL(url).host} returned ${response.status}`);
  return response.text();
}

async function fetchJsonOrThrow(url) {
  const response = await fetchWithTimeout(url, { headers: { Accept: 'application/json', 'User-Agent': 'POW NOW (+https://snownow.vercel.app)' } }, REQUEST_TIMEOUT_MS);
  if (!response.ok) throw new Error(`${new URL(url).host} returned ${response.status}`);
  return response.json();
}

async function buildResortStatus(feed, id) {
  if (feed === 'markup') {
    const parsed = parseMarkupPage(id, await fetchPageOrThrow(MARKUP_PAGES[id].url, MARKUP_PAGES[id].form));
    return parsed && { ...parsed, sourceTimestamp: new Date().toISOString() };
  }
  if (feed === 'vail' || feed === 'alta' || feed === 'loveland') {
    const html = await fetchPageOrThrow(feed === 'vail' ? VAIL_PAGES[id] : feed === 'alta' ? ALTA_PAGE : LOVELAND_PAGE);
    const parsed = feed === 'vail' ? parseVailPage(html) : feed === 'alta' ? parseAltaPage(html) : parseLovelandPage(html);
    return parsed && { ...parsed, sourceTimestamp: new Date().toISOString() };
  }
  if (feed === 'aspen' || feed === 'boyne') {
    const url =
      feed === 'aspen'
        ? `https://www.aspensnowmass.com/aspensnowmass/liftstatus/feed?mountain=${id}`
        : `https://apim-marketing-001.azure-api.net/FeedService/v1/Feed/Facilities/Areas/Lifts/All?resortName=${id}`;
    const normalized = normalizeLiftList(await fetchJsonOrThrow(url), feed);
    return normalized && { ...normalized, sourceTimestamp: new Date().toISOString() };
  }
  if (feed === 'mtnpowder') {
    const normalized = normalizeMtnPowder(await fetchJsonOrThrow(`https://mtnpowder.com/feed?resortId=${id}`));
    return normalized && { ...normalized, sourceTimestamp: new Date().toISOString() };
  }
  const host = POWDR_HOSTS[id];
  const [lifts, trails] = await Promise.all([
    fetchJsonOrThrow(`https://${host}/api/v1/dor/drupal/lifts`),
    fetchJsonOrThrow(`https://${host}/api/v1/dor/drupal/trails`).catch(() => null),
  ]);
  const normalized = normalizePowdr(lifts, trails);
  return normalized && { ...normalized, sourceTimestamp: new Date().toISOString() };
}

/* ---------------------------------------------------------------- router */

function corsHeadersFor(req) {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes('*')) return { 'Access-Control-Allow-Origin': '*' };
  if (typeof origin === 'string' && ALLOWED_ORIGINS.includes(origin)) {
    return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  }
  return {};
}

function originForbidden(req) {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes('*')) return false;
  if (typeof origin !== 'string') return false; // no Origin: not a browser; rate limit applies
  return !ALLOWED_ORIGINS.includes(origin);
}

function sendJson(req, res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...corsHeadersFor(req),
    ...extraHeaders,
  });
  res.end(payload);
}

/** Lets a CDN in front (Vercel's edge) serve repeats of a GET for `seconds` without invoking us. */
const cdnCache = (seconds) => ({
  'Cache-Control': `public, s-maxage=${seconds}, stale-while-revalidate=${Math.round(seconds / 4)}`,
});

/**
 * The raw request body as a string. Serverless runtimes (Vercel's Node
 * functions among them) often consume the stream and hand the parsed body
 * over as `req.body` instead; both shapes are accepted here.
 */
export function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    return Promise.resolve(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
  }
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) req.destroy(new Error('Request body too large.'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function isPoint(value) {
  return value && typeof value.lat === 'number' && typeof value.lon === 'number';
}

/**
 * The router. Exported so a serverless adapter (see `api/[...path].mjs`)
 * can serve exactly the same endpoints as the standalone process.
 */
export async function handleRequest(req, res) {
  try {
    await handle(req, res);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(error);
    if (!res.headersSent) sendJson(req, res, 500, { error: 'Unexpected server error.' });
  }
}

async function handle(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...corsHeadersFor(req),
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
    });
    res.end();
    return;
  }

  if (originForbidden(req)) {
    sendJson(req, res, 403, { error: 'This origin is not allowed to use the POW NOW proxy.' });
    return;
  }

  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

  // Public: alive or not, nothing more. The operational report (keys present, today's Google budget,
  // the breaker) needs `Authorization: Bearer <POWNOW_OPS_TOKEN>`, and is never shown without one set.
  if (req.method === 'GET' && url.pathname === '/api/health') {
    if (!hasOpsAccess(req)) {
      sendJson(req, res, 200, { ok: true });
      return;
    }
    sendJson(req, res, 200, {
      ok: true,
      hasApiKey: API_KEY.length > 0,
      hasCotripKey: COTRIP_API_KEY.length > 0,
      hasUdotKey: UDOT_API_KEY.length > 0,
      sharedCache: Boolean(KV_URL && KV_TOKEN),
      cacheSize: cache.size,
      googleRoutes: await budgetStatus(),
      // This instance's own Open-Meteo traffic since it started: requests, locations asked for, failures, stale copies served.
      weather: { ...weatherService.stats },
      // This instance's NRCS SNOTEL traffic: requests, failures (with the last one's kind and timing), last-good copies served.
      snotel: { ...snotelService.stats },
      // The historical record: the latest run of each job, with its counts (server/history.mjs).
      history: await historyStatus(),
    });
    return;
  }

  // The history job's in-process requests (server/internalFetch.mjs) are not a browser's and skip the limit.
  // Address lookups count on their own: someone setting a start must not be refused because the page behind them just loaded.
  const findingPlace = url.pathname === '/api/places';
  if (!req[INTERNAL_CALLER] && rateLimited(findingPlace ? `places:${clientIp(req)}` : clientIp(req), findingPlace ? PLACES_PER_MINUTE : undefined)) {
    const wait = 60 - Math.floor((Date.now() % 60_000) / 1000);
    sendJson(req, res, 429, { error: 'Too many requests. Try again in a minute.' }, { 'Retry-After': String(wait) });
    return;
  }

  /*
   * Browser-friendly check that a local server reaches Google: one route's live outbound curve, Denver to
   * Copper for tomorrow by default. Local development only: Production and Preview answer 404.
   */
  if (req.method === 'GET' && url.pathname === '/api/test-drive') {
    if (ROUTES.runtimeEnv !== 'development') {
      sendJson(req, res, 404, { error: 'Not found.' });
      return;
    }
    const params = url.searchParams;
    const origin = roundOrigin({ lat: Number(params.get('originLat') ?? 39.7392), lon: Number(params.get('originLon') ?? -104.9903) });
    const destination = { lat: Number(params.get('destLat') ?? 39.5022), lon: Number(params.get('destLon') ?? -106.1497) };
    const date = params.get('date') ?? localParts(Date.now() + 86_400_000, TIME_ZONE).dateKey;
    if (!API_KEY) {
      sendJson(req, res, 503, { error: 'GOOGLE_ROUTES_API_KEY is not configured on this server.' });
      return;
    }
    const pool = date === localParts(Date.now(), TIME_ZONE).dateKey ? 'today' : 'plan';
    const answer = await buildTravelCurves(date, [{ origin, destination, direction: 'outbound', timeZone: TIME_ZONE }], { pool });
    sendJson(req, res, 200, { origin, destination, date, ...answer, failure: answer.failure ? publicRoutesFailure(answer.failure) : null });
    return;
  }

  /*
   * Live curves for one whole ranking: every route-direction the client is about to rank, in one request,
   * bought all or nothing (see buildTravelCurves). Today's date spends the Today pool; any other day the
   * Plan pool. Nothing here is cached: each answer was asked of Google for this request.
   */
  if (req.method === 'POST' && url.pathname === '/api/travel-curves') {
    if (!API_KEY) {
      sendJson(req, res, 503, { error: 'GOOGLE_ROUTES_API_KEY is not configured on this server. Set it and restart.' });
      return;
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      sendJson(req, res, 400, { error: 'Malformed JSON body.' });
      return;
    }
    const { date, routes } = body ?? {};
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      sendJson(req, res, 400, { error: 'date must be "YYYY-MM-DD".' });
      return;
    }
    if (
      !Array.isArray(routes) ||
      routes.length === 0 ||
      routes.length > MAX_BATCH_ROUTES ||
      !routes.every(
        (route) =>
          isPlausibleOrigin(route?.origin) &&
          isSupportedDestination(route?.destination) &&
          (route?.direction === 'outbound' || route?.direction === 'return'),
      )
    ) {
      sendJson(req, res, 400, {
        error: `routes must be 1 to ${MAX_BATCH_ROUTES} of { origin, destination, direction, timeZone? }: origin in the mountain West, destination one of the mountains POW NOW covers.`,
      });
      return;
    }
    const zone = resolveTimeZone(routes[0].timeZone);
    const localToday = localParts(Date.now(), zone).dateKey;
    if (date < localToday) {
      sendJson(req, res, 400, { error: 'date must be today or later.' });
      return;
    }
    const pool = date === localToday ? 'today' : 'plan';
    const answer = await buildTravelCurves(date, routes, { pool });
    if (answer.failure) {
      sendJson(req, res, routesFailureStatus(answer.failure), { ...publicRoutesFailure(answer.failure), calls: answer.calls });
      return;
    }
    sendJson(req, res, 200, { curves: answer.curves });
    return;
  }

  // A POST so the address stays out of URLs, and so out of request logs. Never cached.
  if (req.method === 'POST' && url.pathname === '/api/places') {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      sendJson(req, res, 400, { error: 'Malformed JSON body.' });
      return;
    }
    const query = typeof body?.query === 'string' ? body.query.replace(/\s+/g, ' ').trim() : '';
    if (query.length < 2 || query.length > PLACE_QUERY_MAX) {
      sendJson(req, res, 400, { error: `query must be an address, town or ZIP of 2 to ${PLACE_QUERY_MAX} characters.` });
      return;
    }
    try {
      sendJson(req, res, 200, { places: await findPlaces(query, { fetchJson: fetchJsonOrThrow, isWest: isPlausibleOrigin }) });
    } catch {
      sendJson(req, res, 502, { error: 'Address lookup is not answering.' });
    }
    return;
  }

  // Asked before the button is drawn, so nobody is offered a check that can only fail. Spends nothing.
  if (req.method === 'GET' && url.pathname === '/api/live-check') {
    sendJson(req, res, 200, { available: await liveCheckAvailable() }, cdnCache(120));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/live-check') {
    if (!API_KEY) {
      sendJson(req, res, 503, { error: 'Live traffic is not configured on this server.', upstream: { kind: 'not_configured' } });
      return;
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      sendJson(req, res, 400, { error: 'Malformed JSON body.' });
      return;
    }
    const routes = body?.routes;
    if (
      !Array.isArray(routes) ||
      routes.length === 0 ||
      routes.length > LIVE_CHECK_MAX ||
      !routes.every(isCheckableDrive)
    ) {
      sendJson(req, res, 400, {
        error: `routes must be 1 to ${LIVE_CHECK_MAX} of { origin, destination }: one end in the mountain West, the other one of the mountains POW NOW covers.`,
      });
      return;
    }
    let leased;
    try {
      leased = await routesStore.acquireLease(riderLeaseName(clientIp(req)), LIVE_CHECK_COOLDOWN_MS);
    } catch (error) {
      warnStore('rider lease', error);
      const failure = ownFailure('budget_unverifiable', 'today');
      sendJson(req, res, routesFailureStatus(failure), publicRoutesFailure(failure));
      return;
    }
    if (!leased) {
      sendJson(req, res, 429, {
        error: 'One live traffic check every few minutes.',
        upstream: { kind: 'rider_cooldown' },
        retryAfterSeconds: Math.round(LIVE_CHECK_COOLDOWN_MS / 1000),
      });
      return;
    }
    // Expired cooldowns are cleared as new ones are taken, so the table holds only live ones.
    await routesStore.pruneExpired?.(RIDER_LEASE_PREFIX).catch((error) => warnStore('rider lease prune', error));
    const answer = await buildLiveCheck(routes);
    if (answer.failure) {
      sendJson(req, res, routesFailureStatus(answer.failure), publicRoutesFailure(answer.failure));
      return;
    }
    sendJson(req, res, 200, { drives: answer.drives, checkedAt: new Date().toISOString() });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/road-conditions') {
    if (!COTRIP_API_KEY) {
      sendJson(req, res, 503, { error: 'COTRIP_API_KEY is not configured on this server; road conditions are unavailable.' });
      return;
    }
    let events;
    try {
      events = await cachedOrCompute('cotrip:events', ROAD_CACHE_TTL_MS, buildRoadEvents);
    } catch (error) {
      sendJson(req, res, 502, { error: error instanceof Error ? error.message : 'CDOT request failed.' });
      return;
    }
    if (!events) {
      sendJson(req, res, 502, { error: 'CDOT returned a response this proxy does not recognize.' });
      return;
    }
    sendJson(req, res, 200, events, cdnCache(Math.round(ROAD_CACHE_TTL_MS / 1000)));
    return;
  }

  // CDOT's measured highway travel times, for the stretches CDOT publishes: see `normalizeTravelTimes`.
  if (req.method === 'GET' && url.pathname === '/api/travel-times') {
    if (!COTRIP_API_KEY) {
      sendJson(req, res, 503, { error: 'COTRIP_API_KEY is not configured on this server; travel times are unavailable.' });
      return;
    }
    let times;
    try {
      times = await readTravelTimes();
    } catch (error) {
      sendJson(req, res, 502, { error: error instanceof Error ? error.message : 'CDOT request failed.' });
      return;
    }
    if (!times) {
      sendJson(req, res, 502, { error: 'CDOT returned a response this proxy does not recognize.' });
      return;
    }
    sendJson(req, res, 200, times, cdnCache(60));
    return;
  }

  // UDOT road conditions (registered Developer API key): see "UDOT road conditions" above.
  if (req.method === 'GET' && url.pathname === '/api/udot-road-conditions') {
    if (!UDOT_API_KEY) {
      sendJson(req, res, 503, { error: 'UDOT_API_KEY is not configured on this server.', notConfigured: true });
      return;
    }
    let conditions;
    try {
      conditions = await cachedOrCompute('udot:road-conditions', ROAD_CACHE_TTL_MS, buildUdotRoadConditions);
    } catch (error) {
      sendJson(req, res, 502, { error: redactForLog(error instanceof Error ? error.message : 'UDOT request failed.', [UDOT_API_KEY]) });
      return;
    }
    if (!conditions) {
      sendJson(req, res, 502, { error: 'UDOT returned a response this proxy does not recognize.' });
      return;
    }
    sendJson(req, res, 200, conditions, cdnCache(Math.round(ROAD_CACHE_TTL_MS / 1000)));
    return;
  }

  // Caltrans chain controls (public, no key): see "Caltrans chain controls" above.
  if (req.method === 'GET' && url.pathname === '/api/chain-controls') {
    let controls;
    try {
      controls = await cachedOrCompute('caltrans:chain-controls', ROAD_CACHE_TTL_MS, () => buildChainControls());
    } catch (error) {
      sendJson(req, res, 502, { error: error instanceof Error ? error.message : 'Caltrans request failed.' });
      return;
    }
    if (!controls) {
      sendJson(req, res, 502, { error: 'No Caltrans district answered.' });
      return;
    }
    sendJson(req, res, 200, controls, cdnCache(Math.round(ROAD_CACHE_TTL_MS / 1000)));
    return;
  }

  // Shared Open-Meteo forecasts for the app's own forecast points: see "Shared weather" above.
  if (req.method === 'GET' && url.pathname === '/api/weather') {
    const kind = url.searchParams.get('kind');
    const span = kind === 'outlook' ? 'near' : url.searchParams.get('span');
    const keys = (url.searchParams.get('points') ?? '').split('|').filter(Boolean);
    const allowed =
      kind === 'outlook' ? SUPPORTED_WEATHER_POINT_KEYS.forecast : kind === 'forecast' || kind === 'point' || kind === 'drive' ? SUPPORTED_WEATHER_POINT_KEYS[kind] : null;
    if (
      !allowed ||
      (span !== 'near' && span !== 'far') ||
      keys.length === 0 ||
      keys.length > WEATHER_BATCH_MAX ||
      !keys.every((key) => allowed.has(key))
    ) {
      sendJson(req, res, 400, {
        error: `kind must be forecast, point, drive or outlook; span near or far; points 1 to ${WEATHER_BATCH_MAX} of the app's own forecast points, "lat,lon,elevationM" joined by "|".`,
      });
      return;
    }
    const nowMs = Date.now();
    const entries = await weatherService.get(kind === 'outlook' ? 'forecast' : kind, span, keys.map(parsePointKey), nowMs);
    const results = entries.map((entry) =>
      entry ? { payload: kind === 'outlook' ? outlookOf(entry.payload) : entry.payload, fetchedAt: new Date(entry.fetchedAt).toISOString() } : null,
    );
    // Only an all-fresh answer may sit in the CDN: a stale or missing point must be asked again next time.
    const allFresh = entries.every((entry) => entry && weatherService.isFresh(span, entry, nowMs));
    sendJson(req, res, 200, { results }, allFresh ? cdnCache(WEATHER_CDN_SECONDS) : {});
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/snotel') {
    const days = Math.min(14, Math.max(2, Number(url.searchParams.get('days') ?? 8)));
    const batch = url.searchParams.has('stations');
    const stations = batch
      ? [...new Set((url.searchParams.get('stations') ?? '').split(',').filter(Boolean))].sort()
      : [url.searchParams.get('station')];
    if (stations.length === 0 || stations.length > SNOTEL_BATCH_MAX || !stations.every(isTriplet)) {
      sendJson(req, res, 400, {
        error: batch
          ? `stations must be 1 to ${SNOTEL_BATCH_MAX} comma-separated SNOTEL triplets like "842:CO:SNTL".`
          : 'station must be a SNOTEL triplet like "842:CO:SNTL".',
      });
      return;
    }
    let answer;
    try {
      answer = await snotelReadings(stations, days);
    } catch (error) {
      sendJson(req, res, 502, { error: error instanceof Error ? error.message : 'SNOTEL request failed.' });
      return;
    }
    // A stale (last-good or stored) reading is served without CDN caching, so the CDN never extends its
    // life and the next request after NRCS recovers gets NRCS's answer.
    const headers = answer.stale ? {} : cdnCache(Math.round(SNOTEL_CACHE_TTL_MS / 1000));
    if (batch) {
      sendJson(req, res, 200, { readings: answer.readings, stale: answer.stale }, headers);
      return;
    }
    const reading = answer.readings[stations[0]];
    if (!reading) {
      sendJson(req, res, 502, { error: 'SNOTEL returned no reading this proxy can confirm for that station.' });
      return;
    }
    sendJson(req, res, 200, { ...reading, stale: Boolean(reading.stale) }, headers);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/resort-status') {
    const feed = url.searchParams.get('feed');
    const id = url.searchParams.get('id') ?? '';
    const allowed =
      (feed === 'mtnpowder' && MTNPOWDER_IDS.has(id)) ||
      (feed === 'powdr' && Object.hasOwn(POWDR_HOSTS, id)) ||
      (feed === 'aspen' && ASPEN_MOUNTAINS.has(id)) ||
      (feed === 'boyne' && BOYNE_RESORTS.has(id)) ||
      (feed === 'vail' && Object.hasOwn(VAIL_PAGES, id)) ||
      (feed === 'alta' && id === 'alta') ||
      (feed === 'loveland' && id === 'loveland') ||
      (feed === 'markup' && Object.hasOwn(MARKUP_PAGES, id));
    if (!allowed) {
      sendJson(req, res, 400, { error: 'Unknown resort feed.' });
      return;
    }
    let status;
    try {
      const scraped = ['vail', 'alta', 'loveland', 'markup'].includes(feed);
      status = await cachedOrCompute(`resort:${feed}:${id}`, scraped ? RESORT_PAGE_CACHE_TTL_MS : RESORT_FEED_CACHE_TTL_MS, () =>
        buildResortStatus(feed, id),
      );
    } catch (error) {
      sendJson(req, res, 502, { error: error instanceof Error ? error.message : 'Resort feed request failed.' });
      return;
    }
    if (!status) {
      sendJson(req, res, 502, { error: 'The resort feed returned a shape this proxy does not recognize.' });
      return;
    }
    sendJson(req, res, 200, status, cdnCache(Math.round((['vail', 'alta', 'loveland', 'markup'].includes(feed) ? RESORT_PAGE_CACHE_TTL_MS : RESORT_FEED_CACHE_TTL_MS) / 1000)));
    return;
  }

  sendJson(req, res, 404, { error: 'Not found.' });
}

export function createPownowServer() {
  return createServer(handleRequest);
}

// Only listen when run directly; the Vercel adapter and the tests import instead.
const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  createPownowServer().listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(
      `POW NOW proxy on :${PORT} — Google Routes key ${API_KEY ? 'present' : 'MISSING (traffic will 503)'}; ` +
        `CDOT key ${COTRIP_API_KEY ? 'present' : 'missing (roads will 503)'}; ` +
        `shared cache ${KV_URL && KV_TOKEN ? 'on' : 'off'}; origins: ${ALLOWED_ORIGINS.join(', ')}`,
    );
  });
}
