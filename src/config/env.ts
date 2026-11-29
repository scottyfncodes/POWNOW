/**
 * The one place that reads `import.meta.env`. Every other module asks this
 * file for a resolved, typed answer instead of reaching into Vite's env
 * object directly — which is what makes "no keys in the bundle" checkable by
 * inspection: secrets can only leak through here, and nothing here reads one.
 *
 * All three variables are plain configuration, safe to ship in a public
 * bundle (a base URL is not a credential). Absence of every one of them is
 * the supported, default state: POW NOW runs in demo mode with zero
 * environment setup, which is what "safe demo mode when keys are absent"
 * requires.
 */
export type DataMode = 'demo' | 'live';

export interface PownowEnvironment {
  dataMode: DataMode;
  /**
   * Base URL of the data proxy (`server/`). `''` with `proxyConfigured: true`
   * means same-origin — the proxy is deployed beside the frontend as
   * serverless functions under `/api`, which is how the Vercel deployment
   * works. A full URL means a separately hosted proxy.
   */
  trafficApiBaseUrl: string;
  /** False when no proxy was configured at all: traffic, roads and snowpack report unavailable. */
  proxyConfigured: boolean;
  /**
   * CDOT/COtrip road conditions. On by default in live mode — the provider
   * fails safe (`unavailable`) on any response it doesn't recognize, so
   * there's no honesty cost to attempting it; set to "false" to disable
   * outright rather than to opt in. See `cotripRoad.ts` for the still-open
   * verification caveat (this sandbox cannot reach the real endpoint).
   */
  enableRoadConditions: boolean;
}

/**
 * Each variable by name, never the whole `import.meta.env` object: Vite
 * replaces a named `import.meta.env.VITE_X` with that one value at build
 * time, but a whole-object read inlines every `VITE_`-prefixed variable,
 * including the deployment metadata Vercel adds (commit message, author,
 * deployment id) and anything else configured on the project. Vitest serves
 * the same names, so tests can still stub them.
 */
function readEnv(): Record<string, string | undefined> {
  return {
    VITE_DATA_MODE: import.meta.env.VITE_DATA_MODE,
    VITE_API_BASE_URL: import.meta.env.VITE_API_BASE_URL,
    VITE_ENABLE_ROAD_CONDITIONS: import.meta.env.VITE_ENABLE_ROAD_CONDITIONS,
  };
}

/**
 * `VITE_API_BASE_URL` accepts three things: unset (no proxy), a full URL (a
 * separately hosted proxy), or `/` (the proxy is same-origin, under `/api`).
 * The literal `/` is how a build says "same origin" without an empty string
 * being mistaken for "nothing configured".
 */
export function resolveProxyBase(raw: unknown): { base: string; configured: boolean } {
  if (typeof raw !== 'string') return { base: '', configured: false };
  const trimmed = raw.trim();
  if (trimmed === '') return { base: '', configured: false };
  if (trimmed === '/' || trimmed === 'same-origin') return { base: '', configured: true };
  return { base: trimmed.replace(/\/+$/, ''), configured: true };
}

export function resolveEnvironment(): PownowEnvironment {
  const env = readEnv();
  const dataMode = env.VITE_DATA_MODE === 'live' ? 'live' : 'demo';
  const proxy = resolveProxyBase(env.VITE_API_BASE_URL);
  return {
    dataMode,
    trafficApiBaseUrl: proxy.base,
    proxyConfigured: proxy.configured,
    enableRoadConditions: env.VITE_ENABLE_ROAD_CONDITIONS !== 'false',
  };
}
