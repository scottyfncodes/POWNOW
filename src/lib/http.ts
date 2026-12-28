/**
 * A small fetch wrapper every live provider goes through, so timeouts,
 * network failures and malformed JSON turn into one predictable error type
 * instead of each provider inventing its own try/catch shape.
 */
export class ProviderHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly url: string,
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}

export class ProviderTimeoutError extends Error {
  constructor(readonly url: string, readonly timeoutMs: number) {
    super(`Request to ${url} timed out after ${timeoutMs}ms.`);
    this.name = 'ProviderTimeoutError';
  }
}

/** Longer than this is an outage to report, not a pause to wait out. */
const MAX_RETRY_AFTER_S = 60;
let retryAfterMs: number | null = null;

/**
 * How long the busiest refusal since the last call asked us to wait, or
 * `null` when nothing was refused. A ranking asks for dozens of small feeds at
 * once, and a rate limit in front of any of them (429, or 403 from an edge)
 * otherwise reads as "No lift report" until the next visit. Whoever is showing
 * the answer takes the delay and asks again; everything that did arrive is
 * still cached, so only the refused requests go out a second time.
 */
export function takeRetryDelay(): number | null {
  const delay = retryAfterMs;
  retryAfterMs = null;
  return delay;
}

function noteRefusal(response: Response): void {
  if (![403, 429, 503].includes(response.status)) return;
  const seconds = Number(response.headers?.get('retry-after') ?? NaN);
  if (!(seconds > 0 && seconds <= MAX_RETRY_AFTER_S)) return;
  retryAfterMs = Math.max(retryAfterMs ?? 0, seconds * 1000);
}

export interface FetchJsonOptions extends RequestInit {
  /** Aborts and throws ProviderTimeoutError past this. Default 8s. */
  timeoutMs?: number;
}

/**
 * Fetch JSON with a hard timeout. Never throws a raw AbortError or a bare
 * "Unexpected token" JSON.parse error — callers (the providers) catch
 * `ProviderHttpError` / `ProviderTimeoutError` / generic `Error` and turn all
 * three into an honest `unavailable(...)`, never into fabricated data.
 */
export async function fetchJson<T>(url: string, options: FetchJsonOptions = {}): Promise<T> {
  const { timeoutMs = 8000, ...init } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new ProviderTimeoutError(url, timeoutMs);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    noteRefusal(response);
    throw new ProviderHttpError(`${response.status} ${response.statusText}`, response.status, url);
  }

  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Malformed JSON from ${url}.`);
  }
}
