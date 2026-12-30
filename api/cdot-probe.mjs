/**
 * TEMPORARY, Preview only, removed before merge: reads the shape of CDOT's feed with the server's own key.
 * The key is never returned: it is stripped from every string in the answer.
 */
const KEY = process.env.COTRIP_API_KEY ?? '';
const BASE = 'https://data.cotrip.org/api/v1';
const ALLOWED = new Set(['destinations', 'weatherStations', 'plannedEvents', 'signs', 'roadConditions', 'incidents']);

export default async function handler(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const name = url.searchParams.get('feed') ?? '';
  res.setHeader('Cache-Control', 'no-store');
  if (process.env.VERCEL_ENV !== 'preview' || !ALLOWED.has(name) || !KEY) {
    res.statusCode = 404;
    res.end('{}');
    return;
  }
  const match = url.searchParams.get('match');
  const skip = Number(url.searchParams.get('skip') ?? 0);
  const take = Number(url.searchParams.get('take') ?? 5);
  const offset = url.searchParams.get('offset');
  const started = Date.now();
  const upstream = await fetch(`${BASE}/${name}?apiKey=${encodeURIComponent(KEY)}${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`, { signal: AbortSignal.timeout(20000) });
  const text = await upstream.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* reported below */ }
  const features = Array.isArray(body?.features) ? body.features : Array.isArray(body) ? body : [];
  const fields = {};
  const walk = (value, path) => {
    if (Array.isArray(value)) { value.slice(0, 5).forEach((item) => walk(item, `${path}[]`)); return; }
    if (value && typeof value === 'object') { for (const key of Object.keys(value)) if (key !== 'geometry') walk(value[key], path ? `${path}.${key}` : key); return; }
    const entry = (fields[path] ??= { types: {}, sample: value });
    entry.types[value === null ? 'null' : typeof value] = (entry.types[value === null ? 'null' : typeof value] ?? 0) + 1;
  };
  features.forEach((feature) => walk(feature, ''));
  const slim = (feature) => ({ ...feature, geometry: feature?.geometry ? { type: feature.geometry.type, head: JSON.stringify(feature.geometry.coordinates).slice(0, 160) } : null });
  const chosen = match ? features.filter((feature) => new RegExp(match, 'i').test(JSON.stringify(feature.properties ?? feature))) : features;
  const out = JSON.stringify({
    feed: name, status: upstream.status, ms: Date.now() - started, bytes: text.length, now: new Date().toISOString(),
    headers: Object.fromEntries(upstream.headers), envelope: body && !Array.isArray(body) ? Object.keys(body) : null,
    count: features.length, matched: chosen.length, fields: url.searchParams.has('fields') ? fields : undefined,
    features: chosen.slice(skip, skip + take).map(slim), raw: features.length ? undefined : text.slice(0, 500),
  }).split(KEY).join('[key]').split(encodeURIComponent(KEY)).join('[key]');
  res.setHeader('Content-Type', 'application/json');
  res.end(out);
}
