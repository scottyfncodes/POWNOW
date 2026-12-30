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
| `corridor_travel_times` (empty until switched on) | one CDOT travel time for one I-70 stretch and direction, as CDOT published it | `(segment_id, observed_at)` |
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
| CDOT travel times | **Off** | Storage terms not confirmed. Built behind `CORRIDOR_HISTORY_ENABLED`; see below |
| CDOT, UDOT road reports | No | Storage terms not confirmed (see data-sources-and-permissions.md) |
| Caltrans | No | Published permission exists, but nothing here needs its content |
| Resort lift boards, Liftie | No | Terms unknown |
| NWS alerts | No | Public domain, but not needed |

A recommendation's score is POW NOW's own number. Some of its inputs (road
reports, lift boards) come from sources whose storage terms are not
confirmed, so the snapshot keeps only each such feed's status and fetch time,
never its content. Revisit this before any of it is published.

### Corridor history: switching it on

`corridor-times` records CDOT's measured I-70 times by stretch, direction and
the time CDOT gives, so the usual-delay estimates can one day be checked
against real weekends. It is off. Until `CORRIDOR_HISTORY_ENABLED` is exactly
`true` the job answers `{"status":"off"}` and never opens the database.

It stays off until both questions below have an answer. Until then
`docs/checking-i70.md` checks the estimates against live times and keeps none.

**What to ask CDOT** (the contact on data.cotrip.org, naming the API key's
account):

- May an app store the `destinations` travel times it reads, and for how long?
- May it publish averages or error figures worked out from them?
- Is there attribution or a rate limit that applies to stored data?

**What it would cost on Neon** (prices from neon.com/docs/introduction/plans,
read December 30, 2026). The database is 0.25 CU and sleeps after 5 idle
minutes. Each run wakes it for about that long:

| | Compute a month | Free plan (100 CU-hours) | Launch ($0.106 a CU-hour) |
|---|---|---|---|
| Today, without it | about 10 CU-hours (39 h awake, December 1 to 29) | fits | about $1 |
| Every 15 minutes, all day, as built | adds about 65 | about 75 used | adds about $7 |
| Every 15 minutes, 5 a.m. to 9 p.m., Friday to Monday | adds about 25 | about 35 used | adds about $3 |

Storage is not the issue: about 40 I-70 stretches every 15 minutes is roughly
120,000 rows a month, some tens of megabytes, against 1 GB free. The risk on the
free plan is the compute cap: at 100 CU-hours the database stops until the next
month, and the forecast record and the Google call budget stop with it. The
busy-days schedule is the one to choose, and needs a change to the job first.

1. Get CDOT's answers above in writing.
2. Run `npm run db:migrate`, which adds `corridor_travel_times`.
3. Set `CORRIDOR_HISTORY_ENABLED=true` for Production only, and redeploy.
4. Check `history_runs` for `corridor-times` with status `ok`.

Turning it on without step 2 fails each run and records why.

## Schedule

| Job | Cron (UTC) | Mountain time | What it costs upstream |
|---|---|---|---|
| `forecasts-near` | `50 */3 * * *` | every 3 h | Reads the shared weather cache. A point a rider refreshed within the hour costs nothing; otherwise 2 batched Open-Meteo requests (68 points) |
| `forecasts-far` | `55 5,17 * * *` | 10:55 p.m., 10:55 a.m. | Same, for the 16-day span |
| `observations` | `20 15,21 * * *` | 8:20 a.m., 2:20 p.m. | 1 NRCS metadata request and 3 data requests |
| `recommendations` | `35 11 * * *` | 4:35 a.m. | The same proxy calls 18 riders opening the app would make, served in-process from the proxy's caches |
| `corridor-times` | `7,22,37,52 * * * *` | every 15 min | Off: nothing. On: the 2 page reads of CDOT `destinations` riders already share |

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
| `corridor_travel_times`, when on (estimated, not measured) | about 300 B | up to about 5,100 (53 stretches × 96) | about 1.5 MB |
| runs, stations, configs | | | negligible |

About 1.65 MB a day: about 250 MB for a 150-day season, about 600 MB if it
runs all year. The Neon branch's logical size limit is 1 GiB and it held
33 MB before this change. One year fits; before the second, decide between
rolling old forecast hours up into daily totals, ending collection out of
season, or a paid Neon plan. The jobs wake the database about 15 times a day,
a few minutes each at 0.25 CU.

Corridor history would roughly double that, and a run every 15 minutes keeps
the database awake most of the day. Weigh the compute before switching it on.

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

## Verified in production, 2026-12-05 to 2026-12-06

What was observed while the record and the stored-reading fallback went
live (PRs #62, #63, #64). The investigation is closed; see "When to reopen"
below.

**NRCS outages seen**

| When (UTC) | What NRCS did |
|---|---|
| Dec 5, about 08:52 | No answer within 6 s for at least half a minute (production answered 502 before the fixes) |
| Dec 5 20:05 to Dec 6, after 03:42 | 10 to 30 s answers and 504s, then no answer within 30 s |
| Dec 6, about 11:35 | Data and metadata requests timed out |
| Dec 6, by 14:48 | Answering again, 0.6 s |

No nightly pattern: the outages fell at different times of day. A planned
overnight probe of the 08:52 window was not run and will not be; with the
fallback in place, the cause no longer decides whether riders see snowpack.

**Fallback**

- A preview with NRCS pointed at an unroutable address: the first request on
  a cold instance waited out the 10 s timeout, then served 33 of 33 stations
  from Neon, each `stale`; the next request did not call NRCS. Lake
  Eldora's Dec 2 depth, stored as missing, was served as `null`.
- Production, Dec 6 01:35, mid-outage: 33 of 33 stations, `stale`, observed
  through Dec 4, in about 0.35 s. The same request had answered 502 after
  10.5 s before #63.
- Watched every 5 minutes from 01:35 to 03:34: every answer correct, but each
  took about 10.8 s, because each was the first request after the 3-minute
  pause and waited out the full timer. #64 caps that wait at 3 s once NRCS
  is known to be down: measured at 4.1 s, with other requests at 0.4 to 0.6 s.
- The 11:35 recommendations run, during the third outage: 72 snapshots, no
  failures. All 652 contenders with a station kept their depth, recorded with
  the Snowpack feed `stale` and fetched Dec 5 19:17, never as current. The
  other 288 are mountains with no station (`unavailable`).

**Recovery**: by 14:48, with no redeploy or intervention, production served
33 of 33 stations live, observed through Dec 5.

**Scheduled runs** (`history_runs` 1 to 16): runs 1 to 6 were manual
first runs. From run 7 on, every job ran on its own schedule:

| Job | Runs | Result |
|---|---|---|
| `forecasts-near` | 8, 9, 10, 12, 13, 15 | ok, 68 snapshots each |
| `forecasts-far` | 11 (Dec 6 05:55, first scheduled) | ok, 68 |
| `recommendations` | 14 (Dec 6 11:35) | ok, 72, during an outage |
| `observations` | 7 (Dec 5 21:20) | failed: all 3 batches timed out, recorded as such |
| `observations` | 16 (Dec 6 15:20) | ok: 131 new values, 791 already held, no failed batches |

After run 16, Dec 3, 4 and 5 each have all 33 stations. Dec 5 has 131 of
132 values: one NRCS did not publish, so it is absent, not zero. Because
every run re-reads the last 7 days, the failed run 7 left no gap.

## When to reopen

Leave collection to accumulate. Look again only if:

- the fallback fails: `/api/snotel` answers 502 or an empty reading while
  `snow_observations_latest` holds a reading from the last three days;
- collection develops a persistent gap: `observations` fails for more than
  7 days running (the re-read window), or any job stops appearing in
  `history_runs`;
- NRCS outages materially degrade riders' experience: saved readings on most
  days, or waits well beyond the 3 s retry.

## Known limits

- Liftie answers cloud servers with a Cloudflare challenge, so the three
  mountains whose lift status comes only from Liftie have that feed
  unavailable in server-side snapshots. Each snapshot's `feeds` says so.
- Snapshots use the default rider and the city's own clock; a real rider's
  settings and device clock can differ.
- A manual run with the cron secret is recorded with trigger `cron`; only the
  ops token is recorded as `manual`.
