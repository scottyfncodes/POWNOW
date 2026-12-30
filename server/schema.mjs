/**
 * The pownow database schema for the Google budget, its flags, the shared
 * weather cache and the historical record (docs/historical-record.md), applied by `npm run db:migrate` (scripts/db-migrate.mjs),
 * never by a request.
 *
 * Every statement is safe to run again: tables are created only if missing,
 * and a column is added only after the catalogue says it is absent, so a run
 * against an up-to-date database takes no table lock at all (a bare
 * `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` takes an exclusive lock even when
 * it then skips).
 */
export const SCHEMA_STATEMENTS = [
  'CREATE TABLE IF NOT EXISTS routes_cache (key text PRIMARY KEY, value jsonb NOT NULL, expires_at timestamptz NOT NULL)',
  'CREATE TABLE IF NOT EXISTS routes_budget (day date NOT NULL, pool text NOT NULL, used integer NOT NULL, attempts integer NOT NULL DEFAULT 0, PRIMARY KEY (day, pool))',
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'routes_budget' AND column_name = 'attempts'
     ) THEN
       ALTER TABLE routes_budget ADD COLUMN attempts integer NOT NULL DEFAULT 0;
     END IF;
   END $$`,
  // The shared Open-Meteo cache (server/weather.mjs): one row per forecast point, overwritten in place.
  'CREATE TABLE IF NOT EXISTS weather_cache (key text PRIMARY KEY, payload jsonb NOT NULL, fetched_at timestamptz NOT NULL)',

  /*
   * The historical record (server/history.mjs, docs/historical-record.md). Append-only: rows are
   * inserted with ON CONFLICT DO NOTHING on a natural key, never updated, so a job that runs twice
   * writes nothing twice. The one exception is history_runs, each run's own bookkeeping row.
   */
  `CREATE TABLE IF NOT EXISTS history_runs (
     id bigserial PRIMARY KEY,
     job text NOT NULL,
     trigger text NOT NULL,
     started_at timestamptz NOT NULL DEFAULT now(),
     finished_at timestamptz,
     status text NOT NULL DEFAULT 'running',
     deployment text,
     counts jsonb NOT NULL DEFAULT '{}'::jsonb,
     errors jsonb NOT NULL DEFAULT '[]'::jsonb
   )`,
  'CREATE INDEX IF NOT EXISTS history_runs_job_started ON history_runs (job, started_at DESC)',
  // One Open-Meteo forecast for one point, as issued: the shared cache entry's own fetch time is issued_at.
  `CREATE TABLE IF NOT EXISTS forecast_snapshots (
     point_key text NOT NULL,
     span text NOT NULL,
     issued_at timestamptz NOT NULL,
     recorded_at timestamptz NOT NULL DEFAULT now(),
     run_id bigint,
     source text NOT NULL,
     model text NOT NULL,
     mountain_ids text[] NOT NULL,
     latitude real NOT NULL,
     longitude real NOT NULL,
     elevation_m real NOT NULL,
     timezone text NOT NULL,
     hourly_start timestamptz,
     precipitation_mm real[],
     snowfall_cm real[],
     temperature_c real[],
     daily jsonb NOT NULL,
     PRIMARY KEY (point_key, span, issued_at)
   )`,
  'CREATE INDEX IF NOT EXISTS forecast_snapshots_issued ON forecast_snapshots (issued_at)',
  // The SNOTEL stations observations come from, as NRCS describes them. Reference data, refreshed in place.
  `CREATE TABLE IF NOT EXISTS snotel_stations (
     triplet text PRIMARY KEY,
     name text NOT NULL,
     expected_name text NOT NULL,
     name_matches boolean NOT NULL,
     mountain_ids text[] NOT NULL,
     elevation_ft real,
     latitude real,
     longitude real,
     data_time_zone real,
     checked_at timestamptz NOT NULL
   )`,
  // One measured daily value as NRCS published it when fetched. A revision (new value or flags) is a new row.
  `CREATE TABLE IF NOT EXISTS snow_observations (
     id bigserial PRIMARY KEY,
     station_triplet text NOT NULL,
     element text NOT NULL,
     obs_date date NOT NULL,
     value real,
     unit text NOT NULL,
     qc_flag text,
     qa_flag text,
     fetched_at timestamptz NOT NULL,
     run_id bigint,
     source text NOT NULL,
     CONSTRAINT snow_observations_version UNIQUE NULLS NOT DISTINCT (station_triplet, element, obs_date, value, qc_flag, qa_flag)
   )`,
  // The newest published version of each value: what validation should read.
  `CREATE OR REPLACE VIEW snow_observations_latest AS
     SELECT DISTINCT ON (station_triplet, element, obs_date) *
     FROM snow_observations
     ORDER BY station_triplet, element, obs_date, fetched_at DESC, id DESC`,
  // The scoring configuration a recommendation was made with, stored once per distinct configuration.
  `CREATE TABLE IF NOT EXISTS engine_configs (
     config_hash text PRIMARY KEY,
     first_engine_version text NOT NULL,
     first_seen_at timestamptz NOT NULL DEFAULT now(),
     config jsonb NOT NULL
   )`,
  // One city's ranked field for one ski day, as the engine computed it at generated_at.
  `CREATE TABLE IF NOT EXISTS recommendation_snapshots (
     origin_id text NOT NULL,
     target_date date NOT NULL,
     horizon_days smallint NOT NULL,
     generated_at timestamptz NOT NULL,
     run_id bigint,
     engine_version text NOT NULL,
     config_hash text NOT NULL,
     planned_from_minute smallint NOT NULL,
     time_zone text NOT NULL,
     summary jsonb NOT NULL,
     contenders jsonb NOT NULL,
     PRIMARY KEY (origin_id, target_date, horizon_days)
   )`,
  'CREATE INDEX IF NOT EXISTS recommendation_snapshots_target ON recommendation_snapshots (target_date)',
  /*
   * One CDOT travel time for one stretch of highway, as CDOT published it. Append-only, and empty until
   * CORRIDOR_HISTORY_ENABLED is set (docs/historical-record.md): CDOT's storage terms come first.
   */
  `CREATE TABLE IF NOT EXISTS corridor_travel_times (
     corridor_id text NOT NULL,
     segment_id text NOT NULL,
     name text NOT NULL,
     route text NOT NULL,
     direction text NOT NULL CHECK (direction IN ('ascending', 'descending')),
     from_marker real NOT NULL,
     to_marker real NOT NULL,
     minutes real NOT NULL,
     observed_at timestamptz NOT NULL,
     fetched_at timestamptz NOT NULL,
     run_id bigint,
     source text NOT NULL,
     PRIMARY KEY (segment_id, observed_at)
   )`,
  'CREATE INDEX IF NOT EXISTS corridor_travel_times_observed ON corridor_travel_times (corridor_id, observed_at)',
];

/** Run the schema with a Neon-style `sql.query`, one statement at a time. */
export async function migrate(sql) {
  for (const statement of SCHEMA_STATEMENTS) await sql.query(statement);
}
