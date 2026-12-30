/**
 * The historical record: what POW NOW forecast, what was measured, and what
 * it recommended, kept append-only so the engine can later be checked against
 * what actually happened. Schema in server/schema.mjs; schedule, matching and
 * the validation plan in docs/historical-record.md.
 *
 * Five jobs, each one scheduled GET (vercel.json `crons`) to
 * `/api/cron/<job>` (api/cron/[job].mjs):
 *
 *   forecasts-near   every 3 h   each mountain's 7-day forecast as issued
 *   forecasts-far    twice daily the 16-day forecast, daily totals only
 *   observations     twice daily SNOTEL daily values with NRCS quality flags
 *   recommendations  daily       every city's ranked field, today + 3 days
 *   corridor-times   every 15 min CDOT's measured highway times, only with CORRIDOR_HISTORY_ENABLED
 *
 * Forecasts are read through the shared weather cache (server/weather.mjs), so
 * a point a rider refreshed in the last hour costs no Open-Meteo call at all,
 * and one that is stale costs one batched call that riders then reuse.
 * Observations reuse the SNOTEL service (server/snotel.mjs).
 *
 * Every job is:
 *   - authenticated: Vercel's cron secret (`CRON_SECRET`) or the ops token;
 *   - Production-only: Preview deployments share the database and must not
 *     write history, so anything but Production (or a local run) is refused;
 *   - idempotent: every row has a natural key and is inserted ON CONFLICT DO
 *     NOTHING, so a retried or doubled run writes nothing twice;
 *   - observable: one `history_runs` row per run with counts and errors, one
 *     log line, and the latest run per job on the ops health report;
 *   - partial rather than all-or-nothing: a failed batch, station or city is
 *     recorded as an error and the rest is written.
 *
 * Licensing: only sources whose terms allow storage are written (Open-Meteo,
 * CC BY 4.0; NRCS SNOTEL, US Government public data). Nothing from Google
 * Routes, and no UDOT, Caltrans, resort or Liftie content: a recommendation
 * snapshot keeps POW NOW's own numbers and each feed's status. CDOT's terms for
 * storage are not confirmed, so `corridor-times` writes nothing until the
 * owner sets CORRIDOR_HISTORY_ENABLED.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { parsePointKey } from './openMeteo.mjs';
import { isoDateDaysAgo } from './snotel.mjs';
import { CORRIDOR_HISTORY_HIGHWAYS, FORECAST_POINT_MOUNTAINS, SNOTEL_HISTORY_STATIONS } from './supported.mjs';

export const HISTORY_JOBS = ['forecasts-near', 'forecasts-far', 'observations', 'recommendations', 'corridor-times'];
/** Hourly arrays are kept for the first three days of a near forecast; every day keeps daily totals. */
export const HOURLY_HISTORY_HOURS = 72;
/** SNOTEL revises recent days; each run re-reads this many and records only what changed. */
export const OBSERVATION_LOOKBACK_DAYS = 7;
export const SNOTEL_ELEMENTS = { SNWD: 'in', WTEQ: 'in', PREC: 'in', TOBS: 'degF' };
/** SNOTEL stations per AWDB request: three small requests, so one failure loses a third, not all. */
const OBSERVATION_BATCH = 12;
/** A run still "running" after this long was cut off (timeout, crash) and is marked abandoned. */
const ABANDON_AFTER_MINUTES = 15;
/** Every SNOTEL station POW NOW maps reports its daily values on fixed UTC-8 (checked 2026-12-05). */
const SNOTEL_UTC_OFFSET_HOURS = -8;
const HOUR_MS = 3_600_000;

/* ------------------------------------------------------------------ access */

const safeEqual = (given, want) => {
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** 'cron' for Vercel's scheduler, 'manual' for the ops token, null for anyone else. */
export function historyCaller(req, { cronSecret, opsToken }) {
  const header = String(req.headers?.authorization ?? '');
  if (!header.startsWith('Bearer ')) return null;
  const given = header.slice(7);
  if (cronSecret && safeEqual(given, cronSecret)) return 'cron';
  if (opsToken && safeEqual(given, opsToken)) return 'manual';
  return null;
}

/** Production writes history; a local process (not on Vercel) may, for development; Preview never does. */
export const historyAllowed = ({ serverless, runtimeEnv }) => (serverless ? runtimeEnv === 'production' : true);

/* --------------------------------------------------------------- forecasts */

const round = (value, places) => (value === null ? null : Math.round(value * 10 ** places) / 10 ** places);
const numberOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** Sum of every hour, or null when any hour is missing: a gap is never counted as no precipitation. */
function sumOrNull(values) {
  if (values.length === 0 || values.some((value) => value === null)) return null;
  return values.reduce((total, value) => total + value, 0);
}
const present = (values) => values.filter((value) => value !== null);
const maxOrNull = (values) => (present(values).length ? Math.max(...present(values)) : null);
const minOrNull = (values) => (present(values).length ? Math.min(...present(values)) : null);
const meanOrNull = (values) => (present(values).length ? present(values).reduce((a, b) => a + b, 0) / present(values).length : null);

/**
 * One forecast snapshot from a cached Open-Meteo answer, or null when the
 * payload has no usable timeline. Only hours from the first whole hour at or
 * after issuance are kept: the past days the app also asks for are analysis,
 * not forecast. Open-Meteo's hourly precipitation and snowfall are sums over
 * the hour ending at the labelled time.
 */
export function forecastSnapshot(key, span, entry, mountainIds) {
  const payload = entry?.payload;
  const hourly = payload?.hourly;
  const times = hourly?.time;
  const point = parsePointKey(key);
  if (!point || !Array.isArray(times) || times.length === 0 || typeof payload.timezone !== 'string') return null;
  const offsetMs = (numberOrNull(payload.utc_offset_seconds) ?? 0) * 1000;
  const utcOf = (local) => Date.parse(`${local}:00Z`) - offsetMs;
  const firstHour = Math.ceil(entry.fetchedAt / HOUR_MS) * HOUR_MS;
  const start = times.findIndex((time) => utcOf(time) >= firstHour);
  if (start < 0) return null;

  const series = (field) => times.map((_, index) => numberOrNull(hourly[field]?.[index]));
  const fields = {
    precipitation: series('precipitation'),
    snowfall: series('snowfall'),
    temperature: series('temperature_2m'),
    wind: series('windspeed_10m'),
    gust: series('windgusts_10m'),
    cloud: series('cloudcover'),
    visibility: series('visibility'),
    freezing: series('freezinglevel_height'),
    probability: series('precipitation_probability'),
  };

  // Daily totals in the point's own local days, over the forecast hours only.
  const days = new Map();
  for (let index = start; index < times.length; index += 1) {
    const date = times[index].slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(index);
  }
  const issuedDate = new Date(entry.fetchedAt + offsetMs).toISOString().slice(0, 10);
  const daily = [...days].map(([date, indexes]) => {
    const pick = (values) => indexes.map((index) => values[index]);
    return {
      date,
      leadDays: Math.round((Date.parse(date) - Date.parse(issuedDate)) / 86_400_000),
      hours: indexes.length,
      precipMm: round(sumOrNull(pick(fields.precipitation)), 2),
      snowfallCm: round(sumOrNull(pick(fields.snowfall)), 2),
      tempMinC: round(minOrNull(pick(fields.temperature)), 1),
      tempMaxC: round(maxOrNull(pick(fields.temperature)), 1),
      windMaxKmh: round(maxOrNull(pick(fields.wind)), 1),
      gustMaxKmh: round(maxOrNull(pick(fields.gust)), 1),
      cloudMeanPct: round(meanOrNull(pick(fields.cloud)), 0),
      visibilityMinM: round(minOrNull(pick(fields.visibility)), 0),
      freezingLevelMinM: round(minOrNull(pick(fields.freezing)), 0),
      precipProbabilityMaxPct: round(maxOrNull(pick(fields.probability)), 0),
    };
  });

  const keepHourly = span === 'near';
  const slice = (values, places) => values.slice(start, start + HOURLY_HISTORY_HOURS).map((value) => round(value, places));
  return {
    pointKey: key,
    span,
    issuedAt: new Date(entry.fetchedAt).toISOString(),
    source: 'open-meteo',
    // The app does not name a model, so Open-Meteo blends its best models for the place ("best_match").
    model: 'best_match',
    mountainIds,
    latitude: point.lat,
    longitude: point.lon,
    elevationM: numberOrNull(payload.elevation) ?? point.elevationM,
    timezone: payload.timezone,
    hourlyStart: keepHourly ? new Date(utcOf(times[start])).toISOString() : null,
    precipitationMm: keepHourly ? slice(fields.precipitation, 2) : null,
    snowfallCm: keepHourly ? slice(fields.snowfall, 2) : null,
    temperatureC: keepHourly ? slice(fields.temperature, 1) : null,
    daily,
  };
}

export async function runForecastJob({ span, weather, store, runId, nowMs }) {
  const keys = Object.keys(FORECAST_POINT_MOUNTAINS);
  const entries = await weather.get('forecast', span, keys.map(parsePointKey), nowMs);
  const rows = [];
  const errors = [];
  entries.forEach((entry, index) => {
    const key = keys[index];
    if (!entry) {
      errors.push({ point: key, error: 'No forecast available (Open-Meteo failed and no copy within the stale limit).' });
      return;
    }
    const row = forecastSnapshot(key, span, entry, FORECAST_POINT_MOUNTAINS[key]);
    if (row) rows.push(row);
    else errors.push({ point: key, error: 'Forecast payload had no usable timeline.' });
  });
  const inserted = await store.insertForecasts(rows, runId);
  const issued = rows.map((row) => Date.parse(row.issuedAt));
  return {
    counts: {
      points: keys.length,
      snapshots: rows.length,
      inserted,
      alreadyRecorded: rows.length - inserted,
      missing: keys.length - rows.length,
      oldestIssuedMinutesAgo: issued.length ? Math.round((nowMs - Math.min(...issued)) / 60_000) : null,
    },
    errors,
  };
}

/* ------------------------------------------------------------ observations */

/** SNOTEL's own calendar day at `nowMs`: stations report on fixed UTC-8. */
export const snotelToday = (nowMs) => isoDateDaysAgo(0, nowMs + SNOTEL_UTC_OFFSET_HOURS * HOUR_MS);

export async function runObservationJob({ snotel, store, runId, nowMs }) {
  const triplets = Object.keys(SNOTEL_HISTORY_STATIONS);
  const errors = [];
  const fetchedAt = new Date(nowMs).toISOString();

  // Station identity first: the same name check the app makes, recorded rather than enforced, since a
  // triplet's values are that station's whatever our mapping calls it.
  const stations = await snotel.stationsFor(triplets);
  const stationRows = [];
  for (const triplet of triplets) {
    const station = stations.get(triplet);
    const expected = SNOTEL_HISTORY_STATIONS[triplet];
    if (!station) {
      errors.push({ station: triplet, error: 'NRCS station metadata unavailable; identity not rechecked this run.' });
      continue;
    }
    const name = String(station.name ?? '').trim();
    const nameMatches = name.toLowerCase() === expected.expectedName.toLowerCase();
    if (!nameMatches) errors.push({ station: triplet, error: `NRCS names this station "${name}", expected "${expected.expectedName}".` });
    stationRows.push({
      triplet,
      name,
      expectedName: expected.expectedName,
      nameMatches,
      mountainIds: expected.mountainIds,
      elevationFt: numberOrNull(station.elevation),
      latitude: numberOrNull(station.latitude),
      longitude: numberOrNull(station.longitude),
      dataTimeZone: numberOrNull(station.dataTimeZone),
      checkedAt: fetchedAt,
    });
  }
  await store.upsertStations(stationRows);

  const endDate = snotelToday(nowMs);
  const beginDate = isoDateDaysAgo(OBSERVATION_LOOKBACK_DAYS, Date.parse(`${endDate}T12:00:00Z`));
  const rows = [];
  let failedBatches = 0;
  for (let i = 0; i < triplets.length; i += OBSERVATION_BATCH) {
    const batch = triplets.slice(i, i + OBSERVATION_BATCH);
    let values;
    try {
      values = await snotel.daily(batch, { beginDate, endDate, elements: Object.keys(SNOTEL_ELEMENTS), flags: true });
    } catch (error) {
      failedBatches += 1;
      errors.push({ stations: batch, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
    for (const triplet of batch) {
      const list = values[triplet];
      if (!list || list.length === 0) {
        errors.push({ station: triplet, error: 'NRCS returned no daily values.' });
        continue;
      }
      for (const point of list) {
        rows.push({
          triplet,
          element: point.elementCode,
          date: point.date,
          // Null stays null: NRCS published the day without a value. It is never recorded as zero.
          value: point.value,
          unit: SNOTEL_ELEMENTS[point.elementCode],
          qcFlag: point.qcFlag,
          qaFlag: point.qaFlag,
        });
      }
    }
  }
  const inserted = await store.insertObservations(rows, { runId, fetchedAt });
  return {
    counts: {
      stations: triplets.length,
      stationsChecked: stationRows.length,
      window: `${beginDate}..${endDate}`,
      values: rows.length,
      nullValues: rows.filter((row) => row.value === null).length,
      inserted,
      unchanged: rows.length - inserted,
      failedBatches,
    },
    errors,
    failed: failedBatches * OBSERVATION_BATCH >= triplets.length,
  };
}

/* --------------------------------------------------------- recommendations */

/** A stable short hash of the scoring configuration, so a change of weights is visible in the record. */
export function configHash(config) {
  const canonical = (value) =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
        : value;
  return createHash('sha256').update(JSON.stringify(canonical(config))).digest('hex').slice(0, 16);
}

export async function runRecommendationJob({ engine, store, runId, nowMs, engineVersion, apiBaseUrl }) {
  const { config, rows, failures } = await engine.snapshotRecommendations({ apiBaseUrl, nowMs });
  const hash = configHash(config);
  await store.upsertEngineConfig({ hash, engineVersion, config });
  const inserted = await store.insertRecommendations(rows, { runId, engineVersion, configHash: hash });
  return {
    counts: {
      snapshots: rows.length,
      inserted,
      alreadyRecorded: rows.length - inserted,
      failed: failures.length,
      contenders: rows.reduce((total, row) => total + row.contenders.length, 0),
      configHash: hash,
    },
    errors: failures,
    failed: rows.length === 0,
  };
}

/* ---------------------------------------------------------- corridor times */

/** The published stretches that lie on a modelled ski highway, as history rows. */
export function corridorRows(segments, highways = CORRIDOR_HISTORY_HIGHWAYS) {
  return segments.flatMap((segment) => {
    const direction = segment.toMarker > segment.fromMarker ? 'ascending' : 'descending';
    const highway = highways.find(
      (candidate) =>
        candidate.routes[direction] === segment.route &&
        Math.min(segment.fromMarker, segment.toMarker) >= candidate.fromMarker &&
        Math.max(segment.fromMarker, segment.toMarker) <= candidate.toMarker,
    );
    return highway ? [{ ...segment, corridorId: highway.corridorId, direction }] : [];
  });
}

export async function runCorridorJob({ travelTimes, store, runId }) {
  const times = await travelTimes();
  if (!times) throw new Error('CDOT returned travel times this server does not recognize.');
  const rows = corridorRows(times.segments);
  const inserted = await store.insertCorridorTimes(rows, { runId, fetchedAt: times.checkedAt });
  return {
    counts: { published: times.segments.length, onCorridor: rows.length, inserted, alreadyRecorded: rows.length - inserted },
    errors: [],
    failed: rows.length === 0,
  };
}

/* ------------------------------------------------------------------- store */

const CHUNK = 20;
const chunks = (list, size = CHUNK) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));
const realArray = (field) =>
  `CASE WHEN jsonb_typeof(r->'${field}') = 'array'
     THEN ARRAY(SELECT x::real FROM jsonb_array_elements_text(r->'${field}') WITH ORDINALITY AS t(x, n) ORDER BY n) END`;

/** The history tables over Neon's HTTP driver (`sql.query(text, params)`). */
export function createHistoryStore(sql) {
  const count = async (text, params) => {
    const rows = await sql.query(text, params);
    return Number(rows[0]?.n ?? 0);
  };
  return {
    async startRun(job, trigger, deployment) {
      await sql.query(
        `UPDATE history_runs SET status = 'abandoned', finished_at = now()
         WHERE status = 'running' AND started_at < now() - interval '${ABANDON_AFTER_MINUTES} minutes'`,
      );
      const rows = await sql.query('INSERT INTO history_runs (job, trigger, deployment) VALUES ($1, $2, $3) RETURNING id', [job, trigger, deployment]);
      return Number(rows[0].id);
    },
    async finishRun(id, status, counts, errors) {
      await sql.query('UPDATE history_runs SET status = $2, finished_at = now(), counts = $3::jsonb, errors = $4::jsonb WHERE id = $1', [
        id,
        status,
        JSON.stringify(counts),
        JSON.stringify(errors.slice(0, 50)),
      ]);
    },
    async latestRuns() {
      return sql.query(
        `SELECT DISTINCT ON (job) id, job, trigger, status, started_at, finished_at, counts
         FROM history_runs ORDER BY job, started_at DESC`,
      );
    },
    async insertForecasts(rows, runId) {
      let inserted = 0;
      for (const chunk of chunks(rows)) {
        inserted += await count(
          `WITH ins AS (
             INSERT INTO forecast_snapshots (point_key, span, issued_at, run_id, source, model, mountain_ids, latitude, longitude,
               elevation_m, timezone, hourly_start, precipitation_mm, snowfall_cm, temperature_c, daily)
             SELECT r->>'pointKey', r->>'span', (r->>'issuedAt')::timestamptz, $2::bigint, r->>'source', r->>'model',
               ARRAY(SELECT jsonb_array_elements_text(r->'mountainIds')), (r->>'latitude')::real, (r->>'longitude')::real,
               (r->>'elevationM')::real, r->>'timezone', (r->>'hourlyStart')::timestamptz,
               ${realArray('precipitationMm')}, ${realArray('snowfallCm')}, ${realArray('temperatureC')}, r->'daily'
             FROM jsonb_array_elements($1::jsonb) AS r
             ON CONFLICT DO NOTHING
             RETURNING 1)
           SELECT count(*)::int AS n FROM ins`,
          [JSON.stringify(chunk), runId],
        );
      }
      return inserted;
    },
    async upsertStations(rows) {
      if (rows.length === 0) return;
      await sql.query(
        `INSERT INTO snotel_stations (triplet, name, expected_name, name_matches, mountain_ids, elevation_ft, latitude, longitude, data_time_zone, checked_at)
         SELECT r->>'triplet', r->>'name', r->>'expectedName', (r->>'nameMatches')::boolean, ARRAY(SELECT jsonb_array_elements_text(r->'mountainIds')),
           (r->>'elevationFt')::real, (r->>'latitude')::real, (r->>'longitude')::real, (r->>'dataTimeZone')::real, (r->>'checkedAt')::timestamptz
         FROM jsonb_array_elements($1::jsonb) AS r
         ON CONFLICT (triplet) DO UPDATE SET name = EXCLUDED.name, expected_name = EXCLUDED.expected_name, name_matches = EXCLUDED.name_matches,
           mountain_ids = EXCLUDED.mountain_ids, elevation_ft = EXCLUDED.elevation_ft, latitude = EXCLUDED.latitude,
           longitude = EXCLUDED.longitude, data_time_zone = EXCLUDED.data_time_zone, checked_at = EXCLUDED.checked_at`,
        [JSON.stringify(rows)],
      );
    },
    async insertObservations(rows, { runId, fetchedAt }) {
      let inserted = 0;
      for (const chunk of chunks(rows, 500)) {
        inserted += await count(
          `WITH ins AS (
             INSERT INTO snow_observations (station_triplet, element, obs_date, value, unit, qc_flag, qa_flag, fetched_at, run_id, source)
             SELECT r->>'triplet', r->>'element', (r->>'date')::date, (r->>'value')::real, r->>'unit', r->>'qcFlag', r->>'qaFlag',
               $2::timestamptz, $3::bigint, 'nrcs-awdb'
             FROM jsonb_array_elements($1::jsonb) AS r
             ON CONFLICT DO NOTHING
             RETURNING 1)
           SELECT count(*)::int AS n FROM ins`,
          [JSON.stringify(chunk), fetchedAt, runId],
        );
      }
      return inserted;
    },
    async insertCorridorTimes(rows, { runId, fetchedAt }) {
      if (rows.length === 0) return 0;
      return count(
        `WITH ins AS (
           INSERT INTO corridor_travel_times (corridor_id, segment_id, name, route, direction, from_marker, to_marker, minutes, observed_at, fetched_at, run_id, source)
           SELECT r->>'corridorId', r->>'id', r->>'name', r->>'route', r->>'direction', (r->>'fromMarker')::real, (r->>'toMarker')::real,
             (r->>'minutes')::real, (r->>'updatedAt')::timestamptz, $2::timestamptz, $3::bigint, 'cdot-cotrip'
           FROM jsonb_array_elements($1::jsonb) AS r
           ON CONFLICT DO NOTHING
           RETURNING 1)
         SELECT count(*)::int AS n FROM ins`,
        [JSON.stringify(rows), fetchedAt, runId],
      );
    },
    async upsertEngineConfig({ hash, engineVersion, config }) {
      await sql.query(
        'INSERT INTO engine_configs (config_hash, first_engine_version, config) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING',
        [hash, engineVersion, JSON.stringify(config)],
      );
    },
    async insertRecommendations(rows, { runId, engineVersion, configHash: hash }) {
      let inserted = 0;
      for (const chunk of chunks(rows, 8)) {
        inserted += await count(
          `WITH ins AS (
             INSERT INTO recommendation_snapshots (origin_id, target_date, horizon_days, generated_at, run_id, engine_version, config_hash,
               planned_from_minute, time_zone, summary, contenders)
             SELECT r->>'originId', (r->>'targetDate')::date, (r->>'horizonDays')::smallint, (r->>'generatedAt')::timestamptz, $2::bigint,
               $3, $4, (r->>'plannedFromMinute')::smallint, r->>'timeZone', r->'summary', r->'contenders'
             FROM jsonb_array_elements($1::jsonb) AS r
             ON CONFLICT DO NOTHING
             RETURNING 1)
           SELECT count(*)::int AS n FROM ins`,
          [JSON.stringify(chunk), runId, engineVersion, hash],
        );
      }
      return inserted;
    },
  };
}

/* ----------------------------------------------------------------- runner */

/** Runs one job and records it. Never throws: the outcome is in the returned run. */
export async function runHistoryJob(job, { trigger, deployment, store, weather, snotel, travelTimes, loadEngine, apiBaseUrl, log = console, now = () => Date.now() }) {
  const started = now();
  const runId = await store.startRun(job, trigger, deployment);
  let outcome;
  try {
    if (job === 'forecasts-near' || job === 'forecasts-far') {
      outcome = await runForecastJob({ span: job === 'forecasts-near' ? 'near' : 'far', weather, store, runId, nowMs: started });
      outcome.failed = outcome.counts.snapshots === 0;
    } else if (job === 'observations') {
      outcome = await runObservationJob({ snotel, store, runId, nowMs: started });
    } else if (job === 'corridor-times') {
      outcome = await runCorridorJob({ travelTimes, store, runId });
    } else {
      const engine = await loadEngine();
      outcome = await runRecommendationJob({ engine, store, runId, nowMs: started, engineVersion: deployment, apiBaseUrl });
    }
  } catch (error) {
    outcome = { counts: {}, errors: [{ error: error instanceof Error ? error.message : String(error) }], failed: true };
  }
  const status = outcome.failed ? 'failed' : outcome.errors.length > 0 ? 'partial' : 'ok';
  const counts = { ...outcome.counts, elapsedMs: now() - started };
  try {
    await store.finishRun(runId, status, counts, outcome.errors);
  } catch (error) {
    log.error(`[history] ${job} run ${runId}: could not record its outcome: ${error instanceof Error ? error.message : String(error)}`);
  }
  const line = `[history] ${job} run ${runId} ${status} ${JSON.stringify(counts)}`;
  if (status === 'ok') log.log(line);
  else log.warn(`${line} errors=${JSON.stringify(outcome.errors.slice(0, 5))}`);
  return { runId, job, status, counts, errors: outcome.errors };
}
