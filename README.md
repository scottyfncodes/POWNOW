# POW NOW

**Find your best mountain day.**

POW NOW is a decision engine for ski days. Not a snow report, not a traffic app,
not another conditions dashboard — an app that answers one question:

> What is the best mountain day I can realistically have?

It optimises the whole loop — **HOME → MOUNTAIN → SNOW → MOUNTAIN → HOME** —
for maximum good skiing and minimum miserable driving, and gives you the call:

```
BRECK
9.2
LET'S RIDE.

Leave 5:18 AM · Arrive 7:04 AM
Prime snow 8:10–10:47 AM
Head home 2:42 PM · Home 4:28 PM
```

---

## Where it covers

Colorado, Utah, New Mexico and California — every lift-served mountain worth
a ski-day decision in those four states, from Vail and Alta to Taos and
Mammoth. Start from anywhere: your current location, or any US address, town
or ZIP, competes every mountain within 300 miles. Eighteen cities (Albuquerque,
Denver, Los Angeles, Reno for Tahoe, Salt Lake City, the Bay Area, and more)
also have hand-authored routes, and compete the mountains those reach in a day.

---

## The flow

POW NOW is one page: every mountain, once, sorted by the question you are
asking.

| Sort | Leads with | Then |
|---|---|---|
| **Best day** (where it opens once you've said where you start) | The winner as a card: why it won and, when something could ruin the day, a **Watch out** line with its source | Every other mountain in reach, ranked: when to leave, the drive, overnight snow, what's open, the ticket |
| **Fallen** · **Falling** · **Coming** | The most snow, by name, over that mountain | The rest by snow. Each number says whether a SNOTEL station measured it or the weather model estimated or forecast it |

The app never assumes a city. A first visit opens on **Coming** across every
mountain, and "Where are you starting from?" is asked only where the answer
depends on it: Best day, a mountain's day plan and comparing days.

Best day ranks for today, tomorrow, the weekend or any day up to two months
out. Opened too late to ski, it says so and shows tomorrow; a day the rider
can't have (`cannotMakeIt`) is never a pick and never carries a score. When no
day in reach is worth the drive it says **Stay home**, and why, and the top
mountain reads LEAST BAD (`engine/picks.ts`). Under the winner sit the days
either side of it, only where they really differ: better snow, and an easier
day, each with what it trades in driving, time on snow and road risk. One row under the answer decides which mountains: a search by name,
region, state or pass; near you, everywhere or one state; list or map. **Your
ride** (where you start, your passes, how you ride) opens over the page as a
sheet and is remembered, so today's answer is there when the app opens. A
mountain opens its page, and going back finds the list as you left it.

A mountain has one page, whichever door you came in: the verdict card with your
day by the clock, when to leave and when to head home, the snow clock, the
route, parking, the three nearest alternatives, how the score was built, and
then the mountain itself, down to Grub & Brews. It is built from the same
`recommend()` call as the ranking, so a mountain never has two different days.
Where there is no day to plan (nobody has said where they start, or the ranking
left it out) the same page says so and shows today's conditions and the facts.

**I'm at the mountain**, at the top of the page in every state, asks when to
leave for whoever is already up there, plan or no plan (`#/leave`,
`#/leave/vail`). See "When should I leave?".

Today is the real call. Any other day is a projection, and the cards and the
plan say so, with how sure each call is. Weighing several days at once?
**Other**, at the end of the row of days, picks any date or compares a weekend,
a week or two, and names the day to bet on with its confidence. Each day opens
its own ranking.

---

## Running it

```bash
npm install
npm run dev        # http://localhost:5173 — demo mode, zero setup
npm test           # the full suite (vitest)
npm run build      # type-check + production bundle
npm run preview    # serve the built app
npm run server     # the data proxy (server/index.mjs) — needed for traffic, roads and snowpack
```

To run the full live stack locally: `npm run server` in one terminal with the
keys from `.env.example` in its environment, and `VITE_DATA_MODE=live
VITE_API_BASE_URL=http://localhost:8787 npm run dev` in another.

Node 20+ required. **With no environment variables set, the app runs entirely
in demo mode** — no API keys, no services, no network calls beyond loading the
page. See "Going live" below for what each optional variable turns on.

---

## Your ride

The engine has always modeled a person — how much they value sleep, powder,
quiet, an early night, a short drive — but until recently the only person it
modeled was the default one. The **Your ride** sheet is the whole personal
layer:

- **Passes you hold**, by version: Epic, Epic Local, Keystone Plus; Ikon, Ikon
  Base, Ikon Session; Mountain Collective; Indy. A mountain your version
  covers on that date scores as if the ticket were free, because for you it
  is; the card reads "On your Epic Pass" instead of a walk-up price. Blackout
  dates, left-out mountains and day counts are in `data/passes.ts`, for the
  2026-27 season; where a seller's rule couldn't be confirmed the app says to
  check. Mountains that aren't covered still appear, with the price. "Only show mountains on
  my pass" narrows the field, and quietly stands down if it would leave
  nothing reachable.
- **Sleep or send**, **what you're chasing** (corduroy ↔ powder), **crowds**,
  **how far you'll drive**, **home by**. Each maps to one `RiderPreferences`
  field the optimiser and scorer already read.

Settings live in this browser only (`localStorage`), are validated field by
field on the way back in, and reset from the sheet. The ranking
follows once, when the sheet closes. Nothing here changes what a ski day means — only whose day it is optimising.

Every plan can leave the app: **Share plan** (the native share sheet, or the
clipboard), **Add to calendar** (an `.ics` with the departure as the event and
a 30-minute alarm) and **Navigate** (Google Maps or Apple Maps). Today's plan
says how old its answer is and has a **Refresh**.

---

## ⚠️ Data honesty

POW NOW can run on demo data, a mix of live and demo, or (mostly) live data —
and it is always honest about which. This is enforced structurally, not by
convention:

- every value carries a `Provenance` stamp (`source`, `observation`,
  `confidence`, and for live data `fetchedAt`/`validUntil`)
- the UI resolves that into exactly one of four words — **LIVE**, **STALE**,
  **DEMO DATA**, **UNAVAILABLE** — via `domain/provenance.ts#displayStatus`,
  and never shows a fifth
- a live value past its own freshness window reads **STALE**, not LIVE
- demo data is never upgraded to LIVE, no matter how fresh it "feels"
- when a feed is unavailable the app says so and declines to fill the gap
  ("Road intel is offline. We can show the mountain, but we're not going to
  fake the drive.")
- a live registry never falls back to demo data, at any point — not per
  request, and not even as a configuration default when something's unset.
  A slot with nothing genuinely live to serve reports `unavailable`,
  mechanically enforced (`providers/index.test.ts`) — see "The production
  data gate" below
- **measured and modeled are different words.** A snow depth from a SNOTEL
  station says MEASURED and names the station, its elevation and its
  distance from the lifts; a snow depth from the weather model says MODELED
  and is shown once, at the forecast point, never per elevation — because a
  model's depth is one grid-cell number however many elevations you ask
  about
- **no evidence, no verdict.** With the weather feed down (or, in a shoulder
  month, no lift report), a day reads **CAN'T CALL IT.** with no score, no
  snow window and no BEST NOW pin, and it ranks below every day that can be
  called. A snow station reading next to no depth still marks a mountain
  NO_SNOW even when the weather feed is down
- tap "Where this data came from" on any recommendation to see every feed's
  status, provider and fetch time individually — the one aggregate badge on
  the card is a summary, not the only source of truth

The demo world is deterministic: the same date always produces the same
mountain day, so recommendations don't flicker and everything is testable.
Day 0 is deliberately shaped into a storm day — the product story starts at
4:47am with snow on the ground.

### Going live

| Feed | Source | Path | What it needs |
|---|---|---|---|
| **Weather** | Open-Meteo | browser → proxy (one shared copy per forecast point, `server/weather.mjs`) → API; browser → API without a proxy, or when the proxy has nothing | Nothing — free, keyless, non-commercial use, CC BY 4.0. Run `npm run db:migrate` so instances share the `weather_cache` table |
| **Weather on the road** | Open-Meteo at six places on I-70 and Berthoud Pass, read at the hour you pass each one | browser → proxy → API | `server/` |
| **Alerts** | NWS, at the mountain and along the drive | browser → API | Nothing — US mountains only; elsewhere reports unavailable |
| **Snowpack** (measured) | NRCS SNOTEL: 33 stations covering 47 of the 68 mountains, in all four states (CO 19, UT 12, CA 11, NM 5) | browser → proxy (one batch request for every station) → API | `server/` deployed + `VITE_API_BASE_URL`. No key. |
| **Drive times** | The app's own route estimate, with I-70's usual slow spots by direction and kind of day, lengthened when the state road report shows wet, snow-packed or chain-law roads | in the browser, no network call | always on |
| **I-70 right now** | CDOT's measured times for named stretches between Vail and Denver, both directions. Shown as the stretch it covers, and used to move the estimate for the next 90 minutes | browser → proxy → API | `server/` + `COTRIP_API_KEY` |
| **Road conditions** | One state agency per corridor (`providers/live/roadReports.ts`): CDOT / COtrip for Colorado, Caltrans chain controls (CWWP2) for California, UDOT for Utah once its key is set. New Mexico has no published API and is not connected. | browser → proxy → API | `server/` + `COTRIP_API_KEY` (free) for CDOT and `UDOT_API_KEY` (free) for UDOT; Caltrans needs no key; `VITE_API_BASE_URL`; `VITE_ENABLE_ROAD_CONDITIONS=false` disables all |
| **Lift ops** | The resort's own feed or page (MtnPowder, POWDR, Aspen, Boyne, Vail Resorts, Alta, Loveland and others), else Liftie | proxy → resort; browser → Liftie | Nothing. 58 mountains read the resort's own feed or page (CO 23, UT 12, NM 6, CA 17), 3 a Liftie id only (NM 1, CA 2), and 7 have no lift source |
| **Crowds** | — | — | Unavailable, always. No trustworthy live source exists |
| **Pricing** | — | — | Unavailable, always. Investigated, unverifiable — official purchase link shown instead |
| **Places** | — | — | Unavailable, always. Never in scope |

```bash
cp .env.example .env
# edit .env — at minimum: VITE_DATA_MODE=live
npm run build
```

`VITE_*` variables are baked into the client bundle **at build time**, not
read at runtime — switching modes means rebuilding, which is also what keeps
demo mode the safe, can't-happen-by-accident default: there is no runtime
toggle to flip on live data without a deliberate build.

### Deploying

**Vercel is the intended host, and one deploy carries everything.** The
frontend builds as static output; the proxy runs as a serverless function
under `/api` on the same origin (`api/[...path].mjs` hands every request to
the router in `server/index.mjs`). `vercel.json` sets the build to live mode
with `VITE_API_BASE_URL=/`, which means "same origin", so no CORS allowlist
is needed and the app never has to apologise for a sleeping proxy.

1. Import the repository in Vercel. Framework: Vite (detected).
2. Project → Settings → Environment Variables:
   - `POWNOW_DATABASE_URL`: the Neon database that holds the shared weather
     cache and the Google budget. Run `npm run db:migrate` against it once.
     Without it each instance keeps its own weather copy in memory and no
     Google call is ever made.
   - `COTRIP_API_KEY` (CDOT roads) and, for Utah, `UDOT_API_KEY`.
   - `GOOGLE_ROUTES_API_KEY` only for the rider-initiated "Check live
     traffic"; rankings never need it.
   - `POWNOW_OPS_TOKEN` to read the full `/api/health` report.
   - `CRON_SECRET` (Production only): Vercel sends it to the history jobs
     scheduled in `vercel.json`; without it they answer 401. See
     [docs/historical-record.md](docs/historical-record.md).
   - Optionally a Redis-compatible REST store (`KV_REST_API_URL` /
     `KV_REST_API_TOKEN`, from an Upstash integration) for the shared
     public-feed cache described below. Production runs without one today.
3. Deploy. `GET /api/health` with the ops token reports which keys and
   cache tiers are live, plus this instance's weather and SNOTEL traffic.

In this project `POWNOW_DATABASE_URL` is set for Production and Preview,
which share one Neon branch (Neon project `cool-surf-26134683`, branch
`main`). Preview deployments never spend the Google budget. Development has
no database variable, so `npm run server` locally runs memory-only.

The proxy also still runs as a plain long-lived process (`npm run server`) on
anything that runs Node, with the frontend built separately and
`VITE_API_BASE_URL` pointing at it. GitHub Pages can host the frontend but
not the proxy; the old Pages workflow was retired when the app moved to
Vercel, so disable Pages in the repository settings or it will keep serving
its last build.

### The proxy

`server/index.mjs` is the one server-side thing this project needs, and it
exists for four reasons a browser can't cover: hold secrets (Google Routes,
CDOT, UDOT), reach hosts that don't serve CORS (CDOT, Caltrans, the resort
feeds), keep one shared copy of each public feed so upstream use doesn't grow
with riders (Open-Meteo, SNOTEL, roads, lift boards), and keep the Google
bill inside one daily budget. It is plain `node:http` (its one dependency is an HTML parser for resort pages) so "does this leak a key
anywhere" is a five-minute read, and the same file serves as the Vercel
function. Endpoints:

| Endpoint | Upstream | Cache |
|---|---|---|
| `GET /api/weather?kind=forecast&span=near&points=...` | Open-Meteo, one shared copy per forecast point (`server/weather.mjs`) | 1 hour (today to day 5), 2 hours (days 6 to 14), in memory and Neon `weather_cache`; a stale copy up to 6 hours old when Open-Meteo fails |
| `POST /api/live-check` | Google Routes, only when a rider taps "Check live traffic" (up) or "Check live traffic home" (back): at most 3 calls, from the Today budget | Never cached (Google's terms) |
| `GET /api/live-check` | Nothing: says whether a check could be answered now, so the button is only drawn when it could | 2 min |
| `POST /api/travel-curves` | Google Routes: one whole ranking, bought from the daily budget all or nothing. Kept for development; no screen calls it | Never cached (Google's terms) |
| `GET /api/road-conditions` | CDOT `roadConditions` + `incidents`, normalized to one event list | 5 min, one statewide fetch serves every corridor |
| `GET /api/travel-times` | CDOT `destinations`: measured highway times, normalized to named stretches in minutes | 2 min |
| `GET /api/chain-controls` | Caltrans CWWP2 chain controls, seven districts | 5 min |
| `GET /api/udot-road-conditions` | UDOT road conditions and restrictions (needs `UDOT_API_KEY`) | 5 min |
| `GET /api/snotel?stations=842:CO:SNTL,...` (or `?station=`) | NRCS AWDB daily depth + SWE, plus station metadata (`server/snotel.mjs`) | 30 min; station metadata 24 hours; when NRCS fails, each station's newest saved reading (memory, or Neon's stored observations) marked `stale` |
| `GET /api/resort-status?feed=mtnpowder&id=93` | A resort's own lift and trail board (MtnPowder, POWDR, Aspen, Boyne, or a resort page), allowlisted ids only | 5 to 10 min |
| `POST /api/places` | What a rider typed as a start: street addresses from the US Census geocoder, towns and ZIPs from Open-Meteo's (`server/places.mjs`). In the body, so an address never reaches a URL or a request log | Never cached |
| `GET /api/health` | `{ ok: true }`; the full report needs `POWNOW_OPS_TOKEN` | — |
| `GET /api/cron/<job>` | The historical record: `forecasts-near`, `forecasts-far`, `observations`, `recommendations`, `corridor-times` (off unless `CORRIDOR_HISTORY_ENABLED=true`). Vercel Cron only (`CRON_SECRET`), Production only | Writes Neon; see docs/historical-record.md |
| `GET /api/test-drive` | Local development only (404 on Vercel) | — |

Guard rails: an origin allowlist (`CORS_ORIGIN`, moot when same-origin), a
per-IP rate limit (`RATE_LIMIT_PER_MINUTE`), Google calls only to the app's
own mountains from a start in the mountain West, and the daily budget
described in "Caching and API cost". A same-day traffic request no longer loses every past
departure time: Google refuses a `departureTime` in the past, so the proxy
drops those grid points and anchors the curve at "now" instead of reporting
the whole day unavailable.

The public feeds (roads, SNOTEL, resort boards) are cached in three tiers:
in memory per instance, in a shared Redis-compatible REST store (Vercel KV /
Upstash) when `KV_REST_API_URL` and `KV_REST_API_TOKEN` are set, and by
Vercel's CDN through `Cache-Control: s-maxage`. Google Routes answers are
never cached anywhere. Every variable is documented in `.env.example`.

### Starting from anywhere

The location button in the header takes two answers. "Use my current location" sends the browser's exact `navigator.geolocation`
coordinates to the same endpoints the known cities use — `origin` and
`destination` there were always plain `{ lat, lon }`, never a place name.
"Set an address" looks the text up through `/api/places` and starts from the
point that comes back; a name that could be several towns is asked about, never
guessed. `engine/addressDrive.ts` times the drive from either point by starting
from the researched drives of the cities around it and adding the difference
in reaching the same highway. A known city keeps its hand-authored routes, and typing its name
uses them; an address inside it, or a town beside it, is never moved to it.
Without a proxy (demo mode) only the known cities can be typed.

The proxy rounds any start to about a kilometre before it calls Google.
Rankings, wherever they start, use the route estimate and call nobody; only "Check
live traffic" reaches Google, and nothing from it is cached. See "Caching and
API cost".

### The production data gate

`createLiveRegistry()` (`providers/live/index.ts`) never returns a
`Demo*Provider` in any slot, under any configuration. This isn't a claim —
it's mechanically enforced: `providers/index.test.ts` constructs a live
registry with every optional knob left unset and asserts none of its eight
provider slots is `instanceof` any of the eight demo classes, then repeats
the check with each knob individually disabled. A slot this registry can't
genuinely serve reports `unavailable` (see `providers/live/unavailable.ts`)
— never the plausible-looking demo number that same slot would show in an
actual demo build.

One caveat, stated precisely: this is a **runtime** guarantee, not a
**bundle-size** one. `providers/index.ts` statically imports both registries
so one function can dispatch between them, and the demo providers' code
remains present as inert bytes in the production bundle, never constructed.

### Snowpack: measured, and named

`SnotelSnowpackProvider` (`providers/live/snotelSnowpack.ts`) reads the NRCS
SNOTEL network — automated stations with a snow pillow, a depth sensor and a
precipitation gauge, most of them within a few miles of a ski area at
base-to-mid-mountain elevation. 33 stations cover 47 of the 68 mountains in
Colorado, Utah, New Mexico and California, all fetched in one batch request. It is the one source in this project that
*measures* snow rather than modeling it. Each reading carries depth, snow
water equivalent, pack density, the 24-hour depth change and a five-day
new-snow **floor** (the sum of positive daily depth changes — settlement
means this undercounts what fell, and the panel says so).

`data/snotelStations.ts` maps each mountain to a station **and the station's
name**. The live provider fetches NRCS's own metadata for the id and refuses
to show a reading whose name doesn't match — so a wrong id fails as
UNAVAILABLE with the actual name in the reason, never as some other
station's depth wearing this mountain's label. A reading more than three days
old is likewise refused. Every station id in the registry was confirmed
against the live NRCS API through the deployed proxy; the name check is what
keeps a future edit honest.

**When NRCS is slow** (`server/snotel.mjs`). On 2026-12-05 production
answered `502 This operation was aborted` for every station: NRCS had not
answered within the proxy's 6-second timer, and because the station-name
lookup was a hard dependency, nothing had been kept to fall back on and
nothing was logged, one slow answer blanked snowpack on every mountain. Now
the name lookup is fetched separately and kept for a day, the data request
has 10 seconds (the browser waits 15), the last good answer is served for up
to 12 hours marked `stale` with the time NRCS actually answered (so the app
reads STALE after 3 hours), and every NRCS failure is logged with the request,
how long it took and why. A station whose name has never been confirmed gets
no reading at all.

Later that day NRCS went down for longer than one instance's memory could
bridge (10 to 30 second answers and 504s from 20:05 UTC), so the proxy now
falls back, station by station, to the readings the history job stores in
Neon (`snow_observations_latest`):

- **Live**: NRCS answered for that station. The panel says MEASURED.
- **Saved**: NRCS failed, timed out or sent nothing for that station, and
  POW NOW has a reading from the last three days, from this instance's
  memory or from Neon, whichever was observed later. The panel says SAVED in
  a neutral chip and names the day the station measured it ("Saved station
  reading for Dec 4; NRCS isn't answering right now."). Its feed row reads
  STALE with the time NRCS gave it out. The Fallen sort's last-24-hours list
  uses the weather model for that mountain instead, and a no-snow call says
  it rests on a saved reading.
- **Unavailable**: nothing in the last three days. The panel shows the
  model's depth, labelled MODELED, or nothing. Never zero.

One silent station never blanks the others. After a failed data request the
proxy leaves NRCS alone for 3 minutes and serves saved readings at once
rather than make every rider wait out the 10-second timer. After that, one
request at a time asks NRCS again but waits at most 3 seconds (a healthy
NRCS answers in 1 to 4); an answer that comes later is kept for the next
rider. The first production outage after this shipped showed why: with the
full timer, each rider after a quiet spell waited about 11 seconds. Saved
answers are never CDN-cached and the browser reuses one for only 2 minutes,
so a page picks up NRCS's own reading within a few minutes of it coming back. The history job reads NRCS directly
and is unaffected. `/api/health` (with the ops token) counts readings served
from storage (`snotel.storedReadings`), retries it stopped waiting for
(`snotel.retriesOutwaited`) and when NRCS is next tried
(`snotel.breakerOpenUntil`).

All of this was seen working in production through three NRCS outages on
2026-12-05 and 12-06: saved readings during each, automatic recovery after,
and every scheduled history job running on its own schedule. The record,
and when to look at it again, is in
[docs/historical-record.md](docs/historical-record.md#verified-in-production-2026-12-05-to-2026-12-06).

### Mountain operations: a three-tier strategy

`LiveMountainProvider.getOperations` (`providers/live/mountainStatus.ts`)
tries, in order:

1. **The resort's own feed** (`providers/live/officialResortFeed.ts`), read
   through the proxy's `GET /api/resort-status`. Two structured JSON
   platforms were found and checked against the live endpoints on
   2026-10-31: **MtnPowder** (Winter Park, Steamboat, Arapahoe Basin, Deer
   Valley, Solitude, Palisades Tahoe, Mammoth, June, Bear Mountain, Snow
   Summit), **POWDR's day-of-report API** (Copper, Eldora, Snowbird, Boreal, Soda Springs),
   **Aspen Snowmass's lift feed** (Aspen Mountain, Highlands, Snowmass,
   Buttermilk) and **Boyne's feed API** (Brighton).
   Neither sends CORS headers, so the browser can't call them directly; the
   proxy allowlists the ids and normalizes each board to lift and run counts.
   These report runs as well as lifts, so "terrain open" is the real share of
   runs open. MtnPowder's top-level `OperatingStatus` is ignored: A-Basin's
   read "Closed" that morning with Black Mountain Express spinning. A board
   claiming open lifts that hasn't been touched in 36 hours is refused; an
   all-closed board may be old, because a resort that hasn't opened doesn't
   update it.

   Resorts that only publish lift status on a web page are read from that
   page, through the same endpoint: **Vail Resorts** (Vail, Beaver Creek,
   Breck, Keystone, Crested Butte, Park City, Heavenly, Northstar, Kirkwood)
   embed their board as strict JSON in the page, **Alta** likewise with its
   own lifts-and-runs summary, and **Loveland** renders one table per lift.
   Another 26 print theirs as plain markup, read by one short entry each in
   `server/markupPages.mjs`, which also says why the ten without a report
   have none.
   Each page was checked against its robots.txt, is fetched with an honest
   User-Agent, cached for ten minutes so a resort sees one request per
   window however many people use the app, and parsed as JSON only, never
   run as code. A page that changes shape reads as unavailable, not closed.
   A lift turning with no runs open is never a ski day: on Oct 31, 2026
   Heavenly's gondola was running three weeks before opening day.
2. **Liftie** (`providers/live/liftieOperations.ts`), an open-source
   lift-status aggregator with a public JSON endpoint per resort
   (`GET https://liftie.info/api/resort/:id`). The adapter reads Liftie's
   real shape — a `status` map of lift name → `open | hold | scheduled |
   closed` plus a `stats` tally — and cross-checks the two; a disagreement
   is an unrecognized shape and reports `unavailable`. Ids come from Liftie's
   own resort directory (`crested-butte` and `winter-park` are hyphenated;
   Liftie has no Purgatory or Wolf Creek). A pre-opening board reads
   "scheduled to open" only when lifts are actually listed as scheduled; a
   board with nothing open and nothing scheduled is closed at 6am too. As of
   2026-10-31 liftie.info answers cloud servers with a Cloudflare challenge,
   so it could not be verified from here; whether a phone's browser gets the
   same challenge is untested. Every value sourced this way carries
   `Provenance.attribution` saying plainly "Third-party aggregator (Liftie),
   not the resort's own feed".
3. **Unavailable.** No real signal, no invented one. `scoring.ts` and
   `snowClock.ts` impute a neutral value and flag it as imputed, which lowers
   the plan's confidence rather than quietly scoring a made-up number.

### Opening day, closed resorts and early season

Each resort's announced opening date lives in `data/mountainProfiles.ts`,
and `engine/season.ts` reads it. A mountain whose board shows nothing
running before its opening day, or one with no date announced in the autumn
months, is **PRESEASON**: it says "Not open for the season yet. Opening day
is Nov 6 (the resort's projected date)." and is never recommended. A live
board with lifts turning always wins over the calendar, since resorts open
early on good snow. An empty board on a closed resort is never read as a lift
outage or a weather day, and lifts on hold are a hold day, not a closure.

Closed and preseason mountains rank below every open one. When nothing in
reach is confirmed open (everything is closed, not open yet, or has no lift
report in a month when that can mean it isn't open), the ranking says so
and names the first announced opening day instead of dressing a closed or
uncallable mountain up as a pick. The line explaining a pick only compares it
against a mountain that is open and callable, and never on a factor that was a
stand-in on either side.

A mountain with lifts turning but under 45% of its terrain open is open with
limited operations, and its score is capped at 3.0 plus the open share, shown
on the card as a named "Limited terrain: 1 of 147 runs open" deduction. One
run open on a bluebird day scores about 3, not like a normal day.

### Road conditions: authoritative, per corridor, right now

`CotripRoadProvider` (`providers/live/cotripRoad.ts`) reads CDOT's real-time
feed through the proxy: `roadConditions` (surface and chain/traction law by
segment) and `incidents` (closures, crashes), normalized into one event list
and filtered by highway name and a mile-marker window per corridor (a crash
in Grand Junction is on I-70 but not between Denver and Vail). On I-70 the
window is the stretch the route really drives: a closed Eisenhower Tunnel cuts
off Vail and not Loveland, and a closure at Floyd Hill cuts off Winter Park.

What it will and won't claim: `closed` only for an incident CDOT types as a
closure whose message says the *road* is closed (a lane closure is not a road
closure) — because a closure removes the route from consideration entirely
(`engine/inputs.ts`), the one call that must not be made loosely.
`chains-required` when a segment's impacts name a chain or traction law.
`clear` at *medium* confidence when the feed was understood and said nothing
about the corridor. An unrecognized feed is `unavailable`, never clear. And
road status is a right-now fact: for a planned future date it reports
unavailable rather than pretending today's closure will still be there
Saturday.

Scoring prefers this read over anything the traffic source inferred. Google
Routes reports travel time, not surface state, and the traffic client no
longer stamps a fabricated `clear` on its data.

### Ticket pricing: investigated, and genuinely unavailable

Every mountain prices tickets through a dynamic commerce
flow, not a stable public "price for this date" endpoint. Live mode reports
ticket price as `unavailable` for every resort — never the demo model's
plausible number presented as live. The resort's real ticket page is still
shown. A mountain on a pass the rider holds skips the question entirely.

### Crowds: retired from live mode

A calendar heuristic used to stand in here. It was a projection that could be
mistaken for measured attendance, so it was removed; live mode reports
`unavailable` and the scorer imputes a neutral, lightly-weighted value
(`crowds: 0.6` in `config/weights.ts`).

---

## Architecture

```
src/
  domain/       Types and pure primitives. No I/O, no React.
    time.ts       Minutes-since-local-midnight, the engine's unit of time
    dates.ts      DateKey helpers, weekday/holiday logic
    mountain.ts   The generic Mountain model; the passes a rider can hold
    conditions.ts Weather, operations, travel curves, crowds
    snowpack.ts   A measured station reading, distinct from modeled depth
    alerts.ts     Official weather alerts — supplements the forecast only
    road.ts       Authoritative road/corridor status, separate from traffic
    plan.ts       SnowClock, DayScore, DepartureOption, ReturnOption, SkiDayPlan
    provenance.ts Availability<T>, confidence, displayStatus (LIVE/STALE/DEMO/UNAVAILABLE)

  scene/        The drawn mountain: sun, light, weather, terrain renderer (a worker), motion

  config/       Everything tunable, in one place
    weights.ts    Scoring weights, rider preferences (incl. passes), optimiser economics
    env.ts        The one place that reads import.meta.env

  lib/          Small, dependency-free utilities
    cache.ts      TTL cache + memoizeAsync (in-flight de-duplication)
    http.ts       fetchJson with a hard timeout and typed failures
    share.ts      Share text and the .ics calendar event, derived from a plan
    polyline.ts   Google's polyline encoding → real road points for the map
    navigationLinks.ts  Universal links into Google Maps / Apple Maps
    snow.ts       Snow-density physics shared by demo and live weather

  data/         Content, not code
    mountains.ts  The original fifteen Colorado mountains, merged with every regions/ batch
    regions/      One file per state batch — the rest of Colorado, Utah, New Mexico,
                  California — each carrying its mountains, profiles, parking,
                  pricing and demo character together
    buildRoutes.ts  The hand-authored route spec → AccessRoute helper
    origins.ts    The cities with hand-authored routes, plus `gpsOrigin()` for a live GPS fix and `placeOrigin()` for a typed address
    passes.ts     What each pass version covers, by mountain and date
    parkingInfo.ts  Published parking rules, the lot we'd use, and the walk to the lift
    corridors.ts  Shared traffic corridors, their severity and weather region
    resortSources.ts  Per-resort Liftie id, official ops page, official ticket page
    mountainProfiles.ts Researched reference per resort: links, season dates,
                  and Grub & Brews picks (real, named places, never a live feed)
    snotelStations.ts Per-mountain SNOTEL station, with the name the live reading must match
    pricing.ts    Demo lift-ticket rate cards

  providers/    Interfaces first, implementations behind them
    types.ts      Weather · Traffic · Mountain · Pricing · Places · Alerts ·
                  RoadCondition · Snowpack
    demo/         The demo bundle — deterministic, used by every engine test
    live/         Open-Meteo (via the proxy's shared copy, else direct), NWS,
                  CDOT / Caltrans / UDOT road reports, SNOTEL and resort lift
                  boards (via proxy), Liftie, the route estimate, and the
                  rider-initiated Google live check; fetchCache.ts shares one TTL cache
    index.ts      createProviderRegistry() — the one place mode is decided

  engine/       The product's actual intelligence. Pure, testable, no React.
    inputs.ts     Fan-out to providers; a closed corridor removes a route
    routing.ts    resolveAccessRoutes() — the origin abstraction
    addressDrive.ts  Any address's drive, from the researched drives around it
    snowClock.ts  When is the mountain actually good?
    optimize.ts   Joint (leave home × leave mountain) optimisation
    scoring.ts    The number on the card, and why
    picks.ts      Better snow, the easiest day, and when to stay home
    explain.ts    Plain-language reasoning
    plan.ts       buildPlan · recommend · stayOrGo
    future.ts     The range planner: projection with confidence discounting

  ui/           React. Renders plans; contains no business logic.
    hooks/useScreen.ts       Hash routing: every screen is a URL and a history entry
    hooks/usePreferences.ts  Your ride, remembered and validated
    screens/      Home (the one page; homeView.ts is how it is set) · Map ·
                  Mountain (PlanView: its day; FactsView: without one) ·
                  Later (days compared)
    components/MountainCard.tsx · MountainRows.tsx · MountainMap.tsx (Leaflet) ·
                  RideSheet.tsx · RiderSettings.tsx · PlanActions.tsx · NavigateLinks.tsx

server/
  index.mjs     The data proxy and router: roads, resort boards, the Google
                live check and budget; cache, dedup, rate limit, origin
                allowlist. Pure helpers are unit-tested from src/server/.
  weather.mjs   The shared Open-Meteo copy per forecast point (Neon weather_cache)
  snotel.mjs    NRCS SNOTEL: batch readings, day-long station metadata, per-station stored fallback
  routesStore.mjs  The Google budget and breaker, in Neon
  history.mjs   The historical record: forecast, observation and recommendation jobs
  internalFetch.mjs  Lets the history job run the app's engine against this router in-process
  schema.mjs    Every table, applied by `npm run db:migrate`, never by a request
  generated/    history-engine.mjs, the engine built for the history job (`npm run build`)

api/
  [...path].mjs   Vercel: every /api request to server/index.mjs
  cron/[job].mjs  Vercel Cron: one history job

src/history/    The recommendation snapshot the history job runs (the app's own recommend())
```

**The rule that shapes everything:** the UI never talks to a provider, and the
engine never talks to React. `App.tsx` calls exactly one function —
`createProviderRegistry()` — and that function, plus `resolveEnvironment()`
right beside it, are the only two places in the codebase that decide demo
vs. live. Every other file, including every engine test, talks to
`ProviderRegistry` and has no idea which world it's in.

### The Snow Clock

Ski quality is modelled through the day at 15-minute resolution. Fresh snow is
treated as a **consumable stock**, not a static number: it accumulates
overnight, grows while it snows, and is consumed at a rate driven by how many
people are on the hill and how much terrain is open to spread them over.
Everything else — surface temperature, sun, wind, visibility, lift access,
avalanche-control delays — modulates how good the remaining snow is to ski.

"Prime" is the best contiguous stretch relative to the day's own peak, so a day
that never drops below 80 still has a prime window, and a mediocre day still
gets a named best-stretch rather than nothing.

### The optimiser

Morning and afternoon are **not** independent problems. Leaving later can be
worth it if it buys a better exit; skiing longer is only worth it if the drive
home doesn't eat the gain. So `optimizeDay` searches a grid of *(leave home,
leave mountain)* pairs jointly — typically several thousand candidate days per
mountain — and scores each in one currency: **quality-weighted ski minutes**.

One minute of 100-quality skiing is worth 1.0. One minute of 60-quality skiing
is worth 0.6. Drive time, congestion pain, sleep, standing in a dark car park
before the ropes drop, après while the road empties, and a late arrival home
are all converted into that same currency by `OPTIMIZER_CONFIG` — not by magic
numbers sprinkled through the code.

Selection is two-stage: the utility function narrows the field, and the
**published score makes the final call**, so the app can never recommend 4:54am
while displaying a better number next to 5:30am.

Good snow late in the day is never a reason to skip the day. The score reads
wind, crowds and the best window over the hours skied, so a first turn more than
an hour after the lifts open costs points by name (`LATE_START`). And a trip has
to earn its drive: a short day must last at least as long as the driving, a full
day can carry more (`WORTH_THE_DRIVE`, `tooMuchRoad`). Past that point a time is
never offered, "When to leave" says when it comes, and the day reads **Not worth
the drive** however good the snow.

### Travel outlook

Each plan carries one read of its own round trip, up and home: Favorable,
Elevated risk, High risk, Avoid travel or Not enough data
(`engine/outlook.ts`, thresholds in `config/outlook.ts`). The worse direction
governs, and every reason is tagged Live, Forecast, Typical pattern or
Unavailable. The winner card shows it in one line; "The round trip" on the
mountain page shows everything behind it. It is never a claim that a road is
safe. Snow, wind, warnings, reports and closures on either leg set the `roads`
factor, the way home counting as much as the way up; High risk and Avoid travel
also cap the score. See `docs/data-sources-and-permissions.md`, "The travel outlook".

When the pick has less snow than a close rival and won on the round trip, the
card says so: "4 inches less than Vail, about 45 minutes less driving", or
"2 inches less than Vail, without its risk on the road home."

### Leave home, head home

The winner card answers three questions on a phone's first screen: where, when
to leave, when to head home. The two times are windows (`engine/windows.ts`,
limits in `config/windows.ts`): every departure around the best one whose day
scores within a tenth of a point and whose drive is within ten minutes, at most
75 minutes wide. One line under each says what missing it usually costs
("Later can add 35 minutes") or how to skip a rush the plan sits in ("Leave by
12:45 PM to save about 25 minutes"). They rest on the same drive estimate as the
rest of the card, so they carry its tag.

### When should I leave?

`engine/headHome.ts` needs a mountain, a home and the clock, and no plan. It
walks the drive home in quarter hours to 9 PM, marks the departures that are
slow (15 minutes over the quickest still to come) or a high risk in the return
outlook, and answers in one line: "Leave by 1:45 or wait until 6:15." Leaving
now, the best window and the window to avoid each carry a home-arrival range,
an allowance we chose (`config/headHome.ts`), not a measured error. A live tag
covers only the highway an agency is timing; the rest is still estimated, and
the tag says so.

A closed highway or a warning not to travel is the whole answer: no time is
offered. A location is asked for only on tap, used on the device to find the
mountain, and dropped. "Check live traffic home" is the rider's choice: now and
at most two later times, the later ones labelled as Google's predictions.

### Scoring

Thirteen weighted factors — snow, the 5-day snow cycle, snow timing, weather,
wind, terrain, operations, travel burden, traffic, roads, crowds, useful ski
time, ticket — plus named post-hoc penalties for costs that have no upper
bound (getting home hours late).

The most snow is not always the mountain worth driving to, so the drive's three
factors (minutes, traffic, and the road on each leg) together weigh a little
more than the three snow factors. A big snow lead still wins when the drives are
alike. Crowds are weighted *lightly* on purpose: they already wear down the snow
clock.

A missing feed produces a neutral, **explicitly flagged** value and lowers the
day's confidence. It never silently becomes a plausible-looking number.

The score is decision support. It is not a measurement of anything.

### How good are the I-70 times?

`npm run check:i70` watches the live road for a few hours and prints how far off
the usual pattern and the short forecast were from CDOT's measured times. It
also runs by itself on ski mornings and afternoons (the "Check I-70 times"
workflow). It keeps none of CDOT's times. See `docs/checking-i70.md`.

### Adding a mountain

Add an entry to `src/data/mountains.ts` with its access routes, a Liftie id in
`resortSources.ts` and a SNOTEL station in `snotelStations.ts`. Nothing in the
engine, the scoring, the optimiser or the UI knows any mountain's name.
`dataset.test.ts` proves it by planning a wholly invented mountain.

### Why the winner changes

The demo data is tuned for *causal* differentiation, not variety for its own
sake. Each mountain has an identity and a condition that punishes it, and the
weather generator produces the conditions that expose them:

| Mountain | Wins when | Loses when |
|---|---|---|
| Vail | It dumps and the wind stays down | Wind, crowds, the drive |
| Beaver Creek | It's blowing everywhere else | Modest snow, furthest up I-70 |
| Breckenridge | Cold, calm, decent snow | Wind holds, long control work |
| Keystone | Dry and firm — first chair, best corduroy | Any real storm |
| Winter Park | Real snow and clear roads | Berthoud Pass in a storm |
| Copper | Closest big mountain to Denver, terrain that sorts itself | The top goes on wind hold |
| Crested Butte | Deep enough to justify the drive | The drive |
| Purgatory | The San Juans get the storm | Being nowhere near Denver |
| Wolf Creek | It's deep, and the ticket is $99 | Four and a half hours from Denver |

---

## Tests

```
npm test      # runs on every push and pull request (.github/workflows/ci.yml)
```

The core optimisation logic is tested without rendering any UI, against
hand-built fixtures (`src/test/fixtures.ts`) rather than the demo providers — a
test that fails because the demo weather changed would be telling us nothing.

Coverage spans: snow-clock physics, prime-window selection, scoring (factor
interactions, imputation, the ticket-price ceiling, pass coverage), morning
and return optimisation, the recommendation layer, the range planner, dataset integrity,
planning a mountain the engine has never seen, demo-provider determinism,
provider-failure handling, and the UI end-to-end — including the ten-second
test as an executable acceptance test, honest empty states, rider settings
persisting across visits, share/calendar/refresh, and accessibility.

**Live-data coverage** (against mocked `fetch`): Open-Meteo normalization,
unit conversion, storm recency (real day gaps, dustings ignored, an honest
floor), modeled depth reported once; NWS alert parsing and overlap with the
planned day; Liftie's real response shape, pre-opening boards, stale boards;
the CDOT normalizer's closure/lane-closure/chain-law distinctions and
mile-marker windows; SNOTEL derivations, the station-name check, stale
readings; the Google Routes client's request shape; the proxy's time
arithmetic and past-departure handling (`src/server/proxy.test.ts`); the
shared fetch cache's in-flight de-duplication; `displayStatus`; and a corridor
closure that removes a route from consideration entirely.

**The scenario suite** (`engine/scenarios.test.ts`): fourteen realistic
Colorado ski days, each asserting not just a number but that the plan's own
explanation states the real reason a knowledgeable Colorado skier would
recognise.

---

## Design

Dark by commitment, not by toggle. The app is designed for one specific moment:
a phone held in one hand, in a dark room, at 4:47 in the morning, by someone who
has not had coffee yet. That rules out light backgrounds, small type, dense
tables and anything that needs to be studied.

- mobile-first, one-handed, 44px+ tap targets, minimal typing
- huge numerals, strong hierarchy, generous space
- motion is decoration and switches itself off for `prefers-reduced-motion`
- the answer is given on a mountain (`src/scene/`): terrain drawn in code from
  that mountain's own name, vertical, treeline and steepness, under the sun's
  real position for its place and time, with the plan's own forecast for
  cloud, wind and falling snow and its reported depth on the ground. It is an
  illustration, not a likeness of the resort, and nothing moves in it that the
  data does not say is moving. One frame is rendered in a web worker, kept,
  and only the snow, spindrift and chairs animate over it. A browser without
  worker canvases gets the same screens on a plain dark ground
- charts are hand-rolled SVG (no charting library) and expose their data as
  tables to assistive technology
- the map is a real, pannable Leaflet map on Esri's keyless dark basemap:
  every mountain at its true coordinates, nearby resorts clustered so a tap
  is never ambiguous. It is not a Google map, so no Google drive time or road
  line is ever shown on it (Routes API terms 20.2); in demo mode a clearly
  dashed approximate line shows the direction. Every pin has a real, focusable
  button behind it for keyboard and screen-reader users
- every mountain's page hands the destination to Google Maps
  or Apple Maps with one tap; POW NOW is the decision layer, never the
  navigator
- status is never encoded in colour alone
- one typeface, Archivo, self-hosted and preloaded with the page; no
  third-party font host. External requests in demo mode are the map tiles
  and HaveAnApp Pulse, the cookieless usage counter (`index.html`), which
  keeps a random returning-visitor id on the device
- each screen is a real history entry (`#/location`, `#/setup`,
  `#/mountain/vail`, `#/days`, `#/later`), and links from earlier versions
  still land (`#/profile/vail`, `#/snow`, `#/map`, `#/list`, `#/picks`,
  `#/plan`), so the phone's Back gesture retraces the flow instead of leaving the app, and the in-app back
  arrow pops history rather than piling up entries
- the last city or address you set (one at most) and your ride settings are
  remembered between visits, on the device only; a GPS fix is used for the visit
  only and never written to storage

**The verdict outranks the decimal.** "LET'S RIDE." is pinned to a number the
model reaches a couple of times a season, which is the point of having it.

---

## Caching and API cost

The optimiser asks a provider for one whole travel curve per (route, direction)
and interpolates locally (`engine/travel.ts#travelAt`): it never asks again
per candidate departure time.

- **Client-side**: every live provider except traffic goes through one
  shared TTL cache (`providers/live/fetchCache.ts`) with in-flight sharing.
  Weather 10 min, alerts and roads 5, Liftie 10, SNOTEL 30.
- **Server-side**: Open-Meteo one copy per point for an hour (two for days
  6 to 14) in memory and Neon; road feeds 5 min; SNOTEL 30 min, station
  metadata a day; resort boards 5 to 10. Shared across visitors in memory,
  plus a Redis-compatible store when configured.
- **Google Routes is never cached**, in the browser or on the server. Google
  Maps Platform Terms 3.2.3(b) forbid caching except where the Service
  Specific Terms allow it, and for the Routes API (20.3) that is latitude
  and longitude only.

**Estimate-first.** Every ranking (Plan, the map, the multi-day range,
a GPS start) is timed on the app's own route estimate
(`providers/live/estimateTraffic.ts`): each route's authored free-flow time,
shaped by the usual ski-traffic rush, and lengthened by the route's storm penalty when
CDOT reports wet, snow-packed or chain-law roads (`engine/inputs.ts`). That report fades out over
three hours, and forecast snow on the road takes over. On I-70
the rush is a delay at each bottleneck the drive crosses, by direction and kind
of day, from `data/corridorProfiles` (`engine/corridor.ts` names no road, so
another corridor is another profile); elsewhere it is one generic curve scaled
by the corridor's severity and the weekday. Present-tense words about traffic
are kept for a live CDOT or Google reading; on the estimate the app says
"usually". It makes no network call and uses no Google content. Every estimated drive is labelled
Estimate, with "Not live traffic", and its data source reads ESTIMATE, never
LIVE. Live Google traffic is not part of the default path.

**Simulated, not validated.** Measured against full-curve rankings of the demo
traffic model (a simulation, not real traffic), over 1,296 scenarios
(`src/engine/estimateEval.test.ts`, `POWNOW_EVAL=out.json`), the
estimate's pick is within 0.2 points of the best 87% of the time with no added
error and 83% with 15% unknowable error (worst 1.8 and 2.1). Before I-70 had
its own bottleneck profiles those were 99% and 93%, because the estimate and
the demo model then drew the same I-70 curve. The demo model still draws that
older curve, so the drop measures how far the two now disagree about I-70, not
which is closer to the road. Ranking with no drive data at all managed 57%
(worst 3.0). No real-world validation has been run; see
`docs/data-sources-and-permissions.md`.

**Google Routes budget.** The proxy keeps a budgeted endpoint for a later,
rider-initiated live check; nothing calls it by default. Every Google call is
counted against one daily budget in Postgres (`POWNOW_DATABASE_URL`, Neon),
shared by every instance and reset at midnight Pacific:

- `POST /api/travel-curves` takes one ranking's route-directions and buys its
  cost (one call per departure sampled) whole, atomically, or not at all.
- Today and Plan have separate pools (`ROUTES_DAILY_BUDGET`, default 190,
  of which `ROUTES_PLAN_BUDGET` 40 is Plan's). These are the app's own
  ceiling, kept under the Google Cloud project's configured daily quota.
- A quota, key, billing or permission refusal opens a breaker shared by
  every instance until midnight Pacific.
- It fails closed: with no database, or one that can't be reached, no Google
  call is made. Preview deployments have no budget at all.
- Google drive times, wherever shown, carry the Google Maps logo.

## The historical record

Production keeps an append-only record of what POW NOW forecast, what NRCS
measured and what the engine recommended, so its calls can later be checked
against what happened: every mountain's Open-Meteo forecast eight times a
day as issued, SNOTEL daily values with their quality flags (missing stays
missing, never zero), and every city's ranked field for today and the next
three days with each contender's scoring factors. It reads the same shared
caches riders use, stores only sources whose terms allow it (Open-Meteo,
SNOTEL; never Google, road-report or resort content), and runs on Vercel Cron
(`api/cron/[job].mjs`). Nothing is recalibrated from it and no accuracy is
published yet. Schema, schedule, storage and the validation plan:
[docs/historical-record.md](docs/historical-record.md).

## Data sources and permissions

Which agency reports which roads, the published terms behind each feed, how
long each is cached, rate limits, and what is still unconfirmed:
[`docs/data-sources-and-permissions.md`](docs/data-sources-and-permissions.md).
Draft inquiries to the agencies: [`docs/agency-inquiries.md`](docs/agency-inquiries.md).

## Known limitations

- **Checked against their real endpoints from production:** SNOTEL (every
  station in all four states resolves to its expected name), Open-Meteo
  (the shared `weather_cache`), CDOT roads, Caltrans chain controls and the
  resort feeds listed above. NWS and Liftie are implemented against their
  documented shapes with passing mocked tests; Liftie answers cloud servers
  with a Cloudflare challenge. Each fails safe (`unavailable`) on a shape it
  doesn't recognize.
- **The CDOT mile-marker windows are best knowledge, not confirmed.** A
  wrong window would either miss an event or flag one a few miles off the
  route. They live in one place (`CDOT_ROUTES` in `cotripRoad.ts`).
- **Liftie ids follow Liftie's repository naming** (`breck`, `abasin`,
  `winterpark`, `crestedbutte`, `wolfcreek`…). An id Liftie doesn't have
  404s and reports unavailable; none is guessed from a mountain's name.
- **A same-day traffic curve is only as wide as the day has left.** After
  the morning grid has passed, the outbound curve is a single "now" sample
  and the optimiser's departure choice collapses to it — which is the honest
  answer at 9am.
- **Two time zones.** The proxy's local→UTC conversion is DST-aware and
  tested; the client sends each travel curve's zone (Pacific for California
  mountains, Mountain everywhere else, from `timeZoneForPoint`) and the proxy
  honors only those two. The app's clock is the browser's, so a rider in
  Denver looking at Mammoth sees Mammoth's lift times as if they were
  Denver's — no manual city routes across zones, so the ranked paths never
  mix them.
- **Live road status covers Colorado (CDOT), California (Caltrans chain
  controls) and, once `UDOT_API_KEY` is set, Utah (UDOT).** New Mexico has no
  published API, so its corridors say "not connected yet", never clear. See
  `docs/data-sources-and-permissions.md`.
- **Not every mountain has a snowpack or lift source.** 21 mountains have
  no SNOTEL station close enough to stand for them, and 7 have no lift
  source; those panels say unavailable rather than borrow a neighbor's
  reading.
- **A GPS fix competes mountains within 300 miles** (`GPS_REACH_MILES`), or
  the nearest five if nothing is that close — so a rider in Denver isn't
  planned a day in Tahoe.
- **No crowds, no pricing** — see the sections above for why each is
  `unavailable` by design rather than by gap.

Not built, by design: accounts, saved mountains, notifications, a service
worker (the manifest is in place but nothing is cached offline), webcams,
live parking availability (the parking panel is researched reference, not a
feed), multi-day trips.
