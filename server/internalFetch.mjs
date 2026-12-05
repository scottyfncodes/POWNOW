/**
 * A `fetch` for running the app's own engine inside the scheduled history job.
 *
 * The live providers reach the proxy by URL (`${apiBaseUrl}/api/weather` and
 * so on). Inside the job they are given `INTERNAL_ORIGIN` instead, and this
 * fetch hands those requests straight to the proxy's own router in the same
 * process: no network hop, no second function, the same caches. Every other
 * URL goes to the real fetch, with a User-Agent added for api.weather.gov,
 * which asks every client to identify itself (a browser cannot, a server can).
 *
 * In-process requests carry INTERNAL_CALLER, which the router reads to skip
 * the per-address rate limit meant for browsers. A symbol cannot be sent over
 * HTTP, so no outside request can claim it.
 */
export const INTERNAL_ORIGIN = 'http://pownow.internal';
export const INTERNAL_CALLER = Symbol.for('pownow.internalCaller');
const NWS_USER_AGENT = 'POWNOW history (https://pownow.vercel.app)';

export function createInternalFetch({ handle, baseFetch = globalThis.fetch.bind(globalThis) }) {
  return async function internalFetch(input, init = {}) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(`${INTERNAL_ORIGIN}/`)) {
      if (url.startsWith('https://api.weather.gov/')) {
        const headers = new Headers(init.headers);
        if (!headers.has('User-Agent')) headers.set('User-Agent', NWS_USER_AGENT);
        return baseFetch(input, { ...init, headers });
      }
      return baseFetch(input, init);
    }
    if (init.signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError');
    const path = url.slice(INTERNAL_ORIGIN.length);
    const req = {
      method: (init.method ?? 'GET').toUpperCase(),
      url: path,
      headers: { host: 'pownow.internal', ...Object.fromEntries(new Headers(init.headers)) },
      body: init.body === undefined ? undefined : String(init.body),
      socket: { remoteAddress: 'internal' },
      [INTERNAL_CALLER]: true,
    };
    let status = 200;
    let headers = {};
    let body = '';
    const res = {
      headersSent: false,
      writeHead(code, extra = {}) {
        status = code;
        headers = { ...headers, ...extra };
        this.headersSent = true;
        return this;
      },
      end(payload = '') {
        body = typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8');
      },
    };
    await handle(req, res);
    // 204 and 304 may not carry a body in a Response.
    return new Response(status === 204 || status === 304 ? null : body, {
      status,
      headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, String(value)])),
    });
  };
}
