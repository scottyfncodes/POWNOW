# The historical record

POW NOW keeps what it forecast, what was measured, and what it recommended,
so the engine can later be checked against what actually happened. This
stage only collects evidence. Nothing here recalibrates scoring, and nothing
is published as an accuracy figure. Both wait until there is a season of data
and a validation method someone has reviewed.

Code: `server/history.mjs` (jobs and store), `server/schema.mjs` (tables),
`src/history/recommendationSnapshot.ts` (the engine side),
`api/cron/[job].mjs` (the scheduled entry), schedules in `vercel.json`.

## What is recorded

Every history table is append-only. Rows are inserted with
`ON CONFLICT DO NOTHING` on a natural key and never updated, so a retried or
doubled run writes nothing twice. `history_runs` is the one exception: it is
each run's own bookkeeping row. `snotel_stations` is reference data,
refreshed in place.

| Table | One row is | Natural key |
|---|---|---|
| `forecast_snapshots` | one Open-Meteo forecast for one forecast point, as issued | `(point_key, span, issued_at)` |
| `snow_observations` | one SNOTEL daily value as NRCS published it when fetched | value, flags, station, element and date (a revision is a new row) |
| `snow_observations_latest` (view) | the newest published version of each value | |
| `snotel_stations` | a station's NRCS metadata and whether its name still matches ours | `triplet` |
| `recommendation_snapshots` | one city's ranked field for one ski day | `(origin_id, target_date, horizon_days)` |
| `engine_configs` | a scoring configuration (weights, optimizer, default rider), stored once | `config_hash` |
| `history_runs` | one job run: trigger, deployment, status, counts, errors | `id` |

### Forecast snapshots

- **Issued at** is when Open-Meteo answered: the shared cache entry's own
  fetch time, never the time the job read it.
- **Valid times**: `hourly_start` is the first whole hour at or after
  issuance (UTC). `precipitation_mm[i]`, `snowfall_cm[i]` and
  `temperature_c[i]` belong to the hour ending at `hourly_start + i` hours
  (Open-Meteo sums precipitation over the preceding hour). The hours are
  consecutive in UTC; the first 72 are kept for the near span.
- **Horizon**: `daily[].leadDays` is the local calendar-day distance from
  issuance; an hourly value's lead is its valid time minus `issued_at`.
- **Daily totals** (`daily`, every span) are over each local day's forecast
  hours only, with `hours` saying how many. Precipitation (mm of water),
  snowfall (cm), temperature min/max (°C), wind and gust max (km/h), mean
  cloud cover, minimum visibility, minimum freezing level and maximum
  precipitation probability. A day with any missing hour has a null
  precipitation and snowfall total: a gap is never counted as no snow.
- **Location**: `point_key` (lat, lon, elevation in metres) is each
  mountain's mid-mountain forecast point; `mountain_ids` lists the mountains
  it stands for. Units are Open-Meteo's metric, as fetched.
- **Source and model**: `open-meteo`, `best_match`, Open-Meteo's blend of
  the best models for the place (the app names no model).
- Not recorded: the base and summit temperature and wind points, and the
  seven past days each answer also carries (analysis, not forecast).

### Observations

- NRCS SNOTEL daily values for the 33 stations the app maps (47 mountains):
  snow depth (`SNWD`, in), snow water equivalent (`WTEQ`, in), accumulated
  precipitation since the water year began (`PREC`, in) and the
  observed temperature (`TOBS`, °F).
- Each row keeps NRCS's quality flags (`qc_flag`, `qa_flag`; recent days are
  usually `P`, provisional), the time it was fetched and the run that
  fetched it. The last 7 days are re-read on every run, so a revision is
  recorded as a new row beside the original.
- A day NRCS publishes without a value is stored as `NULL`. Missing is never
  zero. A day NRCS does not publish at all is simply absent.
- Station identity is rechecked each run against the name the app expects;
  a mismatch is recorded in `snotel_stations.name_matches` and as a run
  error. Values are still kept under the triplet, which is their identity.

### Recommendation snapshots

- Every supported starting city (18), for today and the next three days, once
  a day: the app's own `recommend()` with the default rider, today planned
  from the current minute in the city's time zone and later days from 6 a.m.,
  exactly as the app plans them.
- Per row: generation time, the engine version (`git:<commit>` of the
  deployment), the configuration hash (`engine_configs` holds the weights,
  optimizer settings and default preferences), the summary (winner, how many
  contenders, the no-call states) and every contender in ranked order.
- Per contender: score (0 to 10), raw and uncapped scores, confidence, snow
  and operational state, no-call cause, timing issue, drive basis, fresh
  snow, the measured station depth the app showed, recommended departure and
  return, the prime window, every scoring factor's value, which factors were
  imputed, penalties, risk keys, and each feed's status, provider and fetch
  time.
- Not recorded: any headline, reason, note or risk sentence, lift names or
  counts, road-report text, alert text, or anything from Google.

## Sources and storage rights

Checked before anything is persisted.

| Source | Stored? | Basis |
|---|---|---|
| Open-Meteo forecasts | Yes | CC BY 4.0 (open-meteo.com/en/licence), which allows copying and redistribution with credit; free tier is non-commercial (open-meteo.com/en/terms) |
| NRCS SNOTEL | Yes | USDA site policy (usda.gov/policies-and-links): "public information and may be distributed or copied"; US Government work, 17 U.S.C. 105 |
| Google Routes | Never | Google's terms forbid caching Routes results. Rankings never call Google; recommendation snapshots time drives on the route estimate |
| CDOT, UDOT road reports | No | Storage terms not confirmed (see data-sources-and-permissions.md) |
| Caltrans | No | Published permission exists, but nothing here needs its content |
| Resort lift boards, Liftie | No | Terms unknown |
| NWS alerts | No | Public domain, but not needed |

A recommendation's score is POW NOW's own number. Some of its inputs (road
reports, lift boards) come from sources whose storage terms are not
confirmed, so the snapshot keeps only each such feed's status and fetch time,
never its content. Revisit this before any of it is published.

## Schedule

| Job | Cron (UTC) | Mountain time | What it costs upstream |
|---|---|---|---|
| `forecasts-near` | `50 */3 * * *` | every 3 h | Reads the shared weather cache. A point a rider refreshed within the hour costs nothing; otherwise 2 batched Open-Meteo requests (68 points) |
| `forecasts-far` | `55 5,17 * * *` | 10:55 p.m., 10:55 a.m. | Same, for the 16-day span |
| `observations` | `20 15,21 * * *` | 8:20 a.m., 2:20 p.m. | 1 NRCS metadata request and 3 data requests |
| `recommendations` | `35 11 * * *` | 4:35 a.m. | The same proxy calls 18 riders opening the app would make, served in-process from the proxy's caches |

The forecast jobs refresh a point only when its shared copy is past the
window riders already use (1 hour near, 2 hours far), so they can never push
Open-Meteo use above the existing worst case in data-sources-and-permissions.md
(about 8,200 calls a day, under the 10,000 limit). They do capture the
forecast's evolution through the day: eight near snapshots a day per point.

Each job is authenticated (Vercel sends `Authorization: Bearer $CRON_SECRET`;
`POWNOW_OPS_TOKEN`, when set, may run one by hand), runs only on Production
(Preview shares the database, so a Preview deployment answers 403), and runs
in its own function (`api/cron/[job].mjs`, up to 300 seconds).

### Observing it

- `history_runs` has one row per run: `status` is `ok`, `partial` (some
  points, stations or cities failed and are listed in `errors`), `failed`
  (nothing written) or `abandoned` (cut off before it could finish; marked by
  the next run after 15 minutes).
- Each run logs one line, `[history] <job> run <id> <status> {counts}`.
- The endpoint answers 200 for ok and partial and 502 for failed, so Vercel's
  cron view shows a failed run as failed.
- With `POWNOW_OPS_TOKEN`, `/api/health` includes each job's latest run.
- Run one by hand: `curl -H "Authorization: Bearer $TOKEN" https://pownow.vercel.app/api/cron/observations`.

```sql
-- The latest run of each job
SELECT DISTINCT ON (job) job, status, started_at, counts, errors
FROM history_runs ORDER BY job, started_at DESC;
```

## Storage

Measured on PostgreSQL with real-shaped data, including indexes and TOAST:

| Table | Per row | Rows a day | A day |
|---|---|---|---|
| `forecast_snapshots` near | about 2.0 KB | 544 (68 points × 8) | about 1.1 MB |
| `forecast_snapshots` far | about 1.6 KB | 136 | about 0.2 MB |
| `recommendation_snapshots` | about 4.5 KB | 72 | about 0.3 MB |
| `snow_observations` | about 120 B | about 130 new | under 20 KB |
| runs, stations, configs | | | negligible |

About 1.65 MB a day: about 250 MB for a 150-day season, about 600 MB if it
runs all year. The Neon branch's logical size limit is 1 GiB and it held
33 MB before this change. One year fits; before the second, decide between
rolling old forecast hours up into daily totals, ending collection out of
season, or a paid Neon plan. The jobs wake the database about 15 times a day,
a few minutes each at 0.25 CU.

## Matching forecasts to observations (the validation plan)

Nothing below is implemented yet. It is the method the record was designed
for.

**Pairing.** A forecast point and a station are paired through the mountains
they share (`forecast_snapshots.mountain_ids` and
`snotel_stations.mountain_ids`). A station is a few miles from the mountain
at its own elevation; the elevation difference is kept as a covariate, never
adjusted away.

**Time.** Every mapped station reports on fixed UTC-8 (`data_time_zone = -8`,
checked for all 33 on 2026-12-05). A SNOTEL daily value dated D is the
reading at the start of D, so station day D spans D 08:00 UTC to D+1 08:00
UTC. Forecast hours are re-summed into that window from the hourly arrays
(lead times up to 72 hours). Beyond 72 hours only local-day totals exist,
which match the station day exactly in Pacific time and are one hour off in
Mountain time; that hour is stated, not corrected.

**Lead time.** Grouped by hours from `issued_at` to the window's start:
0 to 24, 24 to 48, 48 to 72, days 3 to 6, days 7 to 15.

**Three questions, kept apart:**

1. *Precipitation accuracy (water).* Forecast precipitation (mm) against
   the gauge's daily increment, `PREC(D+1) - PREC(D)` (inches × 25.4). An
   increment with either end missing is excluded and counted; a negative one
   (gauge noise or reset) is excluded. Gauges catch less snow than falls, so
   bias is reported, not corrected.
2. *Snowfall accuracy (depth).* Forecast snowfall (cm) against depth change
   `SNWD(D+1) - SNWD(D)`, and as events (did depth rise at least an inch when
   the forecast said it would). Depth change understates new snow because
   snow settles, so it is also checked against the change in snow water
   equivalent (`WTEQ`) for the same window. Kept separate from precipitation: a
   forecast can get the water right and the snow level wrong.
3. *Recommendation quality.* Separate from both: whether the pick for a day
   stays stable as the day approaches (horizon 3 to 0), whether the
   contenders the engine expected the most snow at measured the most, and how
   often a score rested on imputed factors or unavailable feeds. There is no
   ground truth for "the best day" without asking riders, which needs
   accounts and is out of scope; this stays a set of proxies, labelled as
   such.

Only the newest published observation (`snow_observations_latest`) is
used, unless the question is how much provisional values move.

## Read back by the app

One table is read by the live app: when NRCS fails, `/api/snotel` serves
each station's newest stored depth and SWE from `snow_observations_latest`
(with the station's stored name and position from `snotel_stations`),
marked stale and dated by when NRCS gave the job those values
(`createNeonSnotelFallback` in `server/snotel.mjs`). It only reads. Nothing
else in the record feeds the app.

## Known limits

- Liftie answers cloud servers with a Cloudflare challenge, so the seven
  mountains whose lift status comes only from Liftie have that feed
  unavailable in server-side snapshots. Each snapshot's `feeds` says so.
- Snapshots use the default rider and the city's own clock; a real rider's
  settings and device clock can differ.
- A manual run with the cron secret is recorded with trigger `cron`; only the
  ops token is recorded as `manual`.
