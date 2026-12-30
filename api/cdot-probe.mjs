/**
 * TEMPORARY. Reads the shape of CDOT's public feeds with the server's own key, so the road work that follows is
 * built on real fields and not on a guess. Read only, one upstream call a minute per feed, answers 404 after
 * EXPIRES_AT even if nobody deletes it, and the key is stripped from everything it returns.
 */
const EXPIRES_AT = Date.parse('2027-01-01T00:00:00Z');
const KEY = (process.env.COTRIP_API_KEY ?? '').trim();
const BASE = 'https://data.cotrip.org/api/v1';
const FEEDS = new Set(['destinations', 'weatherStations', 'plannedEvents', 'signs', 'roadConditions', 'incidents']);
const HOLD_MS = 60_000;
const held = new Map();

const redact = (text) => text.split(KEY).join('[key]').split(encodeURIComponent(KEY)).join('[key]');

/** Pages: `next-offset` comes back as a Python bytes literal (b'...'), so both spellings are tried on request. */
async function read(name, { page = 1, mode = 'strip', limit = 0 } = {}) {
  let offset = '';
  let seen = null;
  for (let at = 1; at <= page; at += 1) {
    seen = await readPage(name, offset, limit);
    if (at === page) break;
    const next = seen.nextOffset;
    if (!next || next === 'None') return { ...seen, body: { features: [] }, ended: at };
    offset = mode === 'strip' ? next.replace(/^b'|'$/g, '') : next;
  }
  return seen;
}

async function readPage(name, offset, limit) {
  const id = `${name}|${offset}|${limit}`;
  const copy = held.get(id);
  if (copy && Date.now() - copy.at < HOLD_MS) return copy.value;
  const value = (async () => {
    const response = await fetch(`${BASE}/${name}?apiKey=${encodeURIComponent(KEY)}${limit ? `&limit=${limit}` : ''}${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`, { signal: AbortSignal.timeout(20_000) });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* Not JSON: the status says why. */
    }
    return { status: response.status, bytes: text.length, readAt: new Date().toISOString(), nextOffset: response.headers.get('next-offset'), headerNames: [...response.headers.keys()], body };
  })();
  held.set(id, { at: Date.now(), value });
  return value;
}

function fieldsOf(features) {
  const fields = {};
  const walk = (value, path) => {
    if (Array.isArray(value)) return value.slice(0, 5).forEach((item) => walk(item, `${path}[]`));
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) if (key !== 'geometry') walk(value[key], path ? `${path}.${key}` : key);
      return undefined;
    }
    const type = value === null ? 'null' : typeof value;
    const entry = (fields[path] ??= { sample: value });
    entry[type] = (entry[type] ?? 0) + 1;
    return undefined;
  };
  features.forEach((feature) => walk(feature, ''));
  return fields;
}

export default async function handler(req, res) {
  const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
  const feed = query.get('feed') ?? '';
  const send = (status, value) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', status === 200 ? 'public, max-age=0, s-maxage=60' : 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.end(JSON.stringify(value));
  };
  if (req.method !== 'GET' || Date.now() > EXPIRES_AT || !KEY || !FEEDS.has(feed)) return send(404, { error: 'Not found.' });
  try {
    const { body, ...about } = await read(feed, {
      page: Math.min(6, Math.max(1, Number(query.get('page')) || 1)),
      mode: query.get('mode') === 'raw' ? 'raw' : 'strip',
      limit: Math.min(1000, Math.max(0, Number(query.get('limit')) || 0)),
    });
    const features = Array.isArray(body?.features) ? body.features : [];
    const wanted = (query.get('match') ?? '').toLowerCase().slice(0, 60);
    const chosen = wanted ? features.filter((feature) => JSON.stringify(feature?.properties ?? {}).toLowerCase().includes(wanted)) : features;
    const skip = Math.max(0, Number(query.get('skip')) || 0);
    const take = Math.min(60, Math.max(0, Number(query.get('take')) || 0));
    return send(200, JSON.parse(redact(JSON.stringify({
      feed,
      ...about,
      envelope: body && !Array.isArray(body) ? Object.keys(body) : null,
      count: features.length,
      matched: chosen.length,
      fields: query.has('fields') ? fieldsOf(chosen) : undefined,
      features: chosen.slice(skip, skip + take).map((feature) => ({
        ...feature,
        geometry: feature?.geometry ? { type: feature.geometry.type, head: JSON.stringify(feature.geometry.coordinates).slice(0, 120) } : null,
      })),
    }))));
  } catch {
    return send(502, { error: 'CDOT did not answer.' });
  }
}
