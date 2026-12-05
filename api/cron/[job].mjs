/**
 * Vercel cron entry for the historical record: `GET /api/cron/<job>`, scheduled
 * in vercel.json and handled by `handleHistoryCron` (server/index.mjs, jobs in
 * server/history.mjs). Its own function so it can run longer than the proxy's.
 *
 * The recommendations job runs the app's own engine, built by
 * `npm run build` into server/generated/history-engine.mjs. Its providers
 * reach the proxy at INTERNAL_ORIGIN, which `createInternalFetch` hands to the
 * proxy's router in this same process.
 */
import { handleHistoryCron, handleRequest } from '../../server/index.mjs';
import { createInternalFetch, INTERNAL_ORIGIN } from '../../server/internalFetch.mjs';

let engine = null;
async function loadEngine() {
  if (!engine) {
    globalThis.fetch = createInternalFetch({ handle: handleRequest, baseFetch: globalThis.fetch.bind(globalThis) });
    engine = await import('../../server/generated/history-engine.mjs');
  }
  return engine;
}

export default function handler(req, res) {
  const job = new URL(req.url ?? '/', 'http://localhost').pathname.split('/').pop() ?? '';
  return handleHistoryCron(req, res, { job, loadEngine, apiBaseUrl: INTERNAL_ORIGIN });
}
