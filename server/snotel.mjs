/**
 * Measured snowpack from the NRCS SNOTEL network (the AWDB REST API), shared by
 * the proxy's `/api/snotel` and the history ingestion.
 *
 * Why this is its own module: production answered `502 This operation was
 * aborted` for every SNOTEL request on 2026-12-05 around 08:52 UTC. That text
 * is Node's AbortError from the proxy's own 6 s timer: AWDB had not answered
 * within 6 s. AWDB normally answers in 0.3 to 2 s, so the timer was not the
 * problem on its own; three things turned a slow upstream into an outage:
 *
 *   1. The station-metadata request (only needed to confirm each station's
 *      name) was a hard dependency: if it hung, the readings that had already
 *      arrived were thrown away.
 *   2. Every mapped mountain rides on one batch request, and nothing was kept
 *      to fall back on, so one slow answer blanked snowpack everywhere.
 *   3. The failure was never logged, so the only trace was the 502 itself.
 *
 * Here metadata is fetched separately and kept for a day (a station's name and
 * elevation do not change), the data request gets a 10 s budget (the browser
 * waits 15 s), the last good answer is served for up to 12 hours with the time
 * it was really fetched, and every upstream failure is logged with which
 * request failed, how long it took and why.
 *
 * Station names are still never guessed: a station whose metadata has never
 * been fetched gets no reading at all, so the client's name check cannot be
 * skipped by a metadata outage.
 *
 * NRCS has also been down for a quarter hour and more at a time (10 to 30 s
 * answers and 504s, 2026-12-05 from 20:05 UTC), longer than one instance's
 * memory can bridge on a cold start. So every station NRCS does not answer
 * for is filled, one by one, from the newest reading available: this
 * instance's last good copy, or the observations the history job stores in
 * Neon (`snow_observations_latest`, `createNeonSnotelFallback`), whichever was
 * observed later. Such a reading is marked `stale` and keeps the time NRCS
 * originally gave it out, so it is never shown as current. After a failed data
 * request NRCS is left alone for BREAKER_MS (riders get the stored reading at
 * once instead of each waiting out the timeout); the first request after that
 * asks NRCS again, so recovery needs nothing but NRCS answering.
 */

export const SNOTEL_ENDPOINT = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1';
/** At most this many stations in one batch: one AWDB request, a bounded response. */
export const SNOTEL_BATCH_MAX = 60;
export const DATA_TIMEOUT_MS = 10_000;
export const META_TIMEOUT_MS = 6_000;
/** A station's name, elevation and position: refreshed daily, usable for a week if NRCS is down. */
export const META_TTL_MS = 24 * 60 * 60 * 1000;
export const META_STALE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;
/** SNOTEL publishes daily values; a copy this old is still the latest day, labelled with its real fetch time. */
export const LAST_GOOD_LIMIT_MS = 12 * 60 * 60 * 1000;
/** After a failed data request, NRCS is not asked again for this long; stored readings are served meanwhile. */
export const BREAKER_MS = 3 * 60 * 1000;
/**
 * While NRCS is known to be failing, a rider waits this long for its answer at most, not DATA_TIMEOUT_MS:
 * a healthy NRCS answers a 33-station batch in 1 to 4 s. A slower answer still lands in memory for the
 * next rider if this instance stays up.
 */
export const RETRY_WAIT_MS = 3_000;

const DAY_MS = 86_400_000;

export function isTriplet(value) {
  return typeof value === 'string' && /^\d{1,5}:[A-Z]{2}:SNTL$/.test(value);
}

/** UTC date `days` before `nowMs`, as YYYY-MM-DD (negative `days` is the future). */
export function isoDateDaysAgo(days, nowMs = Date.now()) {
  return new Date(nowMs - days * DAY_MS).toISOString().slice(0, 10);
}

/** Thrown when AWDB gives nothing usable; `kind` says which request and how it failed. */
export class SnotelUpstreamError extends Error {
  constructor(request, kind, detail) {
    super(
      kind === 'timeout'
        ? `NRCS SNOTEL (${request}) did not answer within ${detail} ms.`
        : `NRCS SNOTEL (${request}) failed: ${detail}.`,
    );
    this.name = 'SnotelUpstreamError';
    this.request = request;
    this.kind = kind;
  }
}

const finiteOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const stringOrNull = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * `fetchImpl(url, { signal, headers })` is injectable for tests. `log` gets one
 * `warn` line per upstream failure. `now` is injectable for tests.
 */
export function createSnotelService({
  fetchImpl = (...args) => fetch(...args),
  baseUrl = SNOTEL_ENDPOINT,
  log = console,
  now = () => Date.now(),
  fallback = null,
} = {}) {
  /** triplet -> { station, fetchedAt } */
  const metadata = new Map();
  /** triplet -> { reading, fetchedAt }: the last reading NRCS itself gave for each station. */
  const lastGood = new Map();
  /** NRCS is not asked for data before this time (ms); 0 when it answered last time. */
  let breakerUntil = 0;
  /** True from a failed data request until NRCS answers one again. */
  let nrcsDown = false;
  /** The one request asking NRCS whether it is back, while it is in flight. */
  let retry = null;
  const stats = {
    dataRequests: 0,
    metaRequests: 0,
    failures: 0,
    servedStale: 0,
    skippedWhileDown: 0,
    retriesOutwaited: 0,
    storedReadings: 0,
    breakerOpenUntil: null,
    lastFailure: null,
  };

  async function getJson(request, url, timeoutMs) {
    const started = now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response;
      try {
        response = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
      } catch (error) {
        const aborted = controller.signal.aborted || (error && error.name === 'AbortError');
        throw aborted
          ? new SnotelUpstreamError(request, 'timeout', timeoutMs)
          : new SnotelUpstreamError(request, 'network', error instanceof Error ? error.message : 'network error');
      }
      if (!response.ok) throw new SnotelUpstreamError(request, 'status', `HTTP ${response.status}`);
      try {
        return await response.json();
      } catch {
        throw new SnotelUpstreamError(request, controller.signal.aborted ? 'timeout' : 'shape', controller.signal.aborted ? timeoutMs : 'not JSON');
      }
    } catch (error) {
      stats.failures += 1;
      stats.lastFailure = {
        at: new Date(started).toISOString(),
        request,
        kind: error.kind ?? 'unknown',
        elapsedMs: now() - started,
      };
      log.warn(
        `[snotel] ${request} request failed: kind=${stats.lastFailure.kind} elapsedMs=${stats.lastFailure.elapsedMs} ` +
          `reason=${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Station metadata for `triplets`, from the day-long cache where possible. Never throws. */
  async function stationsFor(triplets) {
    const nowMs = now();
    const missing = triplets.filter((triplet) => {
      const known = metadata.get(triplet);
      return !known || nowMs - known.fetchedAt > META_TTL_MS;
    });
    if (missing.length > 0) {
      stats.metaRequests += 1;
      try {
        const list = missing.map(encodeURIComponent).join(',');
        const body = await getJson('metadata', `${baseUrl}/stations?stationTriplets=${list}`, META_TIMEOUT_MS);
        if (Array.isArray(body)) {
          const fetchedAt = now();
          for (const station of body) {
            if (isTriplet(station?.stationTriplet)) metadata.set(station.stationTriplet, { station, fetchedAt });
          }
        }
      } catch {
        // Logged in getJson. Older metadata (up to a week) still serves below.
      }
    }
    const out = new Map();
    for (const triplet of triplets) {
      const known = metadata.get(triplet);
      out.set(triplet, known && now() - known.fetchedAt <= META_STALE_LIMIT_MS ? known.station : null);
    }
    return out;
  }

  /**
   * Daily values for `triplets` straight from AWDB: `{ triplet: [{ elementCode, date, value, qcFlag, qaFlag }] }`.
   * Throws SnotelUpstreamError. Used by the proxy (via `readings`) and by history ingestion.
   */
  async function daily(triplets, { beginDate, endDate, elements = ['SNWD', 'WTEQ'], flags = false }) {
    stats.dataRequests += 1;
    const list = triplets.map(encodeURIComponent).join(',');
    const url =
      `${baseUrl}/data?stationTriplets=${list}&elements=${elements.join(',')}&duration=DAILY` +
      `&beginDate=${beginDate}&endDate=${endDate}&returnFlags=${flags}&returnOriginalValues=false`;
    const body = await getJson('data', url, DATA_TIMEOUT_MS);
    if (!Array.isArray(body)) throw new SnotelUpstreamError('data', 'shape', 'not a list of stations');
    const out = {};
    for (const triplet of triplets) {
      // A single-station answer may omit the triplet; a batch must match it exactly.
      const station = body.find((entry) => entry?.stationTriplet === triplet) ?? (triplets.length === 1 ? body[0] : null);
      if (!station || !Array.isArray(station.data)) continue;
      const values = [];
      for (const series of station.data) {
        const elementCode = series?.stationElement?.elementCode;
        if (!elements.includes(elementCode)) continue;
        for (const point of series.values ?? []) {
          const date = typeof point?.date === 'string' ? point.date.slice(0, 10) : null;
          if (!date) continue;
          values.push({
            elementCode,
            date,
            value: finiteOrNull(point.value),
            qcFlag: stringOrNull(point.qcFlag),
            qaFlag: stringOrNull(point.qaFlag),
          });
        }
      }
      out[triplet] = values;
    }
    return out;
  }

  /** Stored readings (and stored station identities) from the fallback; never throws. */
  async function fromFallback(method, triplets, ...args) {
    if (!fallback || triplets.length === 0) return {};
    try {
      return (await fallback[method](triplets, ...args)) ?? {};
    } catch (error) {
      log.warn(`[snotel] stored ${method} unavailable: ${error instanceof Error ? error.message : String(error)}`);
      return {};
    }
  }

  /**
   * What `/api/snotel` serves: a reading (or null) per triplet, each marked `stale: true` when it is not
   * NRCS's answer to this request, plus `stale` when any is. Throws only when NRCS failed and no station
   * has anything to fall back on.
   */
  /** NRCS's own readings for `triplets`, remembered as each station's last good copy. */
  async function liveReadings(triplets, days, nowMs) {
    const [values, stations] = await Promise.all([
      daily(triplets, { beginDate: isoDateDaysAgo(days, nowMs), endDate: isoDateDaysAgo(-1, nowMs) }),
      stationsFor(triplets),
    ]);
    // A station NRCS answered for but whose name this instance has never confirmed: the identity NRCS
    // gave the history job, stored in Neon, is just as much NRCS's own.
    const unnamed = triplets.filter((triplet) => !stations.get(triplet) && values[triplet]?.length);
    const storedStations = await fromFallback('stations', unnamed);
    const fetchedAt = now();
    const live = {};
    for (const triplet of triplets) {
      const reading = readingFrom(triplet, values[triplet], stations.get(triplet) ?? storedStations[triplet], fetchedAt);
      if (reading) {
        live[triplet] = { ...reading, stale: false };
        lastGood.set(triplet, { reading: live[triplet], fetchedAt });
      }
    }
    return live;
  }

  /** Asks NRCS, keeping the breaker in step with how it answers (also when the asker stopped waiting). */
  function askNrcs(triplets, days, nowMs) {
    return liveReadings(triplets, days, nowMs).then(
      (live) => {
        nrcsDown = false;
        breakerUntil = 0;
        stats.breakerOpenUntil = null;
        return live;
      },
      (error) => {
        if (error?.request === 'data') {
          nrcsDown = true;
          breakerUntil = now() + BREAKER_MS;
          stats.breakerOpenUntil = new Date(breakerUntil).toISOString();
        }
        throw error;
      },
    );
  }

  /**
   * What `/api/snotel` serves: a reading (or null) per triplet, each marked `stale: true` when it is not
   * NRCS's answer to this request, plus `stale` when any is. Throws only when NRCS failed and no station
   * has anything to fall back on.
   *
   * NRCS is asked normally while it is healthy. Once it has failed: not at all for BREAKER_MS, then by one
   * request at a time that waits RETRY_WAIT_MS at most; everyone else gets stored readings at once.
   */
  async function readings(triplets, days) {
    const nowMs = now();
    let live = {};
    let failure = null;
    if (nowMs < breakerUntil || retry) {
      stats.skippedWhileDown += 1;
      failure = new SnotelUpstreamError('data', 'unavailable', 'not answering; retrying after a short pause');
    } else if (nrcsDown) {
      const attempt = askNrcs(triplets, days, nowMs);
      retry = attempt.finally(() => {
        retry = null;
      });
      retry.catch(() => {}); // its failure is handled by askNrcs and, if still waiting, below
      let timer;
      const outwaited = new Promise((_, reject) => {
        timer = setTimeout(() => {
          stats.retriesOutwaited += 1;
          reject(new SnotelUpstreamError('data', 'timeout', `still not answering after ${RETRY_WAIT_MS} ms`));
        }, RETRY_WAIT_MS);
      });
      try {
        live = await Promise.race([attempt, outwaited]);
      } catch (error) {
        failure = error;
      } finally {
        clearTimeout(timer);
      }
    } else {
      try {
        live = await askNrcs(triplets, days, nowMs);
      } catch (error) {
        failure = error;
      }
    }

    const missing = triplets.filter((triplet) => !live[triplet]);
    const stored = await fromFallback('readings', missing, days);
    const out = {};
    for (const triplet of triplets) {
      if (live[triplet]) {
        out[triplet] = live[triplet];
        continue;
      }
      const remembered = lastGood.get(triplet);
      const memory = remembered && now() - remembered.fetchedAt <= LAST_GOOD_LIMIT_MS ? remembered.reading : null;
      const best = newerReading(memory, stored[triplet] ?? null);
      if (best && best === stored[triplet]) stats.storedReadings += 1;
      out[triplet] = best ? { ...best, stale: true } : null;
    }
    const stale = triplets.some((triplet) => out[triplet]?.stale);
    if (failure && triplets.every((triplet) => !out[triplet])) throw failure;
    if (stale) stats.servedStale += 1;
    return { readings: out, stale };
  }

  return { readings, daily, stationsFor, stats };
}

/** Of two readings for one station, the one observed later (then the one NRCS gave out later); either may be null. */
export function newerReading(a, b) {
  if (!a || !b) return a ?? b ?? null;
  const lastDate = (reading) => reading.series[reading.series.length - 1]?.date ?? '';
  if (lastDate(a) !== lastDate(b)) return lastDate(a) > lastDate(b) ? a : b;
  return Date.parse(a.sourceTimestamp) >= Date.parse(b.sourceTimestamp) ? a : b;
}

/**
 * The fallback over Neon: the newest published SNOTEL values the history job stored
 * (server/history.mjs), as proxy readings. `sourceTimestamp` is when NRCS gave the job its newest value,
 * so a stored reading carries its real age. A value stored as null stays null.
 */
export function createNeonSnotelFallback(sql) {
  async function stations(triplets) {
    const rows = await sql.query(
      'SELECT triplet, name, elevation_ft, latitude, longitude FROM snotel_stations WHERE triplet = ANY($1::text[])',
      [triplets],
    );
    return Object.fromEntries(
      rows.map((row) => [
        row.triplet,
        { stationTriplet: row.triplet, name: row.name, elevation: row.elevation_ft, latitude: row.latitude, longitude: row.longitude },
      ]),
    );
  }
  return {
    stations,
    async readings(triplets, days) {
      const [rows, known] = await Promise.all([
        sql.query(
          `SELECT station_triplet, element, obs_date::text AS date, value, fetched_at
           FROM snow_observations_latest
           WHERE station_triplet = ANY($1::text[]) AND element IN ('SNWD', 'WTEQ') AND obs_date >= $2::date`,
          [triplets, isoDateDaysAgo(days)],
        ),
        stations(triplets),
      ]);
      const out = {};
      for (const triplet of triplets) {
        const mine = rows.filter((row) => row.station_triplet === triplet);
        if (mine.length === 0) continue;
        const values = mine.map((row) => ({
          elementCode: row.element,
          date: row.date,
          value: typeof row.value === 'number' ? row.value : row.value === null ? null : Number(row.value),
          qcFlag: null,
          qaFlag: null,
        }));
        const answeredAt = Math.max(...mine.map((row) => new Date(row.fetched_at).getTime()));
        const reading = readingFrom(triplet, values, known[triplet], answeredAt);
        if (reading) out[triplet] = reading;
      }
      return out;
    },
  };
}

/**
 * One station's proxy reading: daily depth and SWE, oldest first. Null when
 * AWDB sent nothing for it, or when the station's identity can't be confirmed
 * (no metadata, ever): a reading is never shown under a name nobody checked.
 */
export function readingFrom(triplet, values, station, fetchedAt) {
  if (!Array.isArray(values) || values.length === 0 || !station) return null;
  const byDate = new Map();
  for (const point of values) {
    if (point.elementCode !== 'SNWD' && point.elementCode !== 'WTEQ') continue;
    const entry = byDate.get(point.date) ?? { date: point.date, snowDepthIn: null, sweIn: null };
    if (point.value !== null) {
      if (point.elementCode === 'SNWD') entry.snowDepthIn = point.value;
      else entry.sweIn = point.value;
    }
    byDate.set(point.date, entry);
  }
  const series = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (series.length === 0) return null;
  return {
    stationId: triplet,
    stationName: stringOrNull(station.name),
    elevationFt: finiteOrNull(station.elevation),
    latitude: finiteOrNull(station.latitude),
    longitude: finiteOrNull(station.longitude),
    series,
    // When NRCS answered, not when this copy was served: a last-good copy keeps its age.
    sourceTimestamp: new Date(fetchedAt).toISOString(),
  };
}
