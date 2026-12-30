# Outside data: coverage, permissions, caching

The record of which outside data POW NOW shows, on what published terms, how
long it is kept, and what is still unconfirmed. Update it whenever a feed is
added, removed or its terms change. Quotes were read from the sources on
2026-11-29.

**Gate (from 2026-11-29):** a feed goes live when its published API terms
and registration requirements permit the use, and POW NOW complies with them
(documented rate limits, caching, attribution). Written permission from each
agency is not a prerequisite. An agency is contacted only when access needs
its approval, or a material licensing question cannot be settled from its
published documentation. Access controls and explicit usage restrictions are
never bypassed: an undocumented internal endpoint is not a published API.

**Guardrails on every road report:**

- Attributed to the agency by name ("CDOT:", "Caltrans:", "UDOT:").
- A freshness line ("Checked 4 min ago") and a link to the agency's own page.
- No implication of affiliation: the data-sources panel says POW NOW is
  independent and not endorsed by any agency it credits.
- A missing report is never shown as good roads: it reads "Nothing reported on
  this route right now", "not connected yet" or "No road report for this
  route right now", never clear, open or safe.
- **Reevaluate every licence below before introducing ads, a paid tier or any
  other monetization.**

## Coverage today

| State | Road reports | Status | Code |
|---|---|---|---|
| Colorado | CDOT / COtrip: surface conditions, chain and traction law, incidents and closures | Live (since before the estimate-first work). Licence terms not yet confirmed: see below. | `providers/live/cotripRoad.ts`, `server/index.mjs` `/api/road-conditions` |
| Colorado, I-70 only | CDOT / COtrip `destinations`: measured travel times for named highway stretches, both directions, between Vail (mile 177) and Denver | Live. A stretch of highway, never a whole drive. Licence terms as above. | `providers/live/cdotTravelTimes.ts`, `engine/corridor.ts`, `server/index.mjs` `/api/travel-times` |
| California | Caltrans CWWP2 chain controls | Live. Chain controls only: no closures, no surface conditions. | `providers/live/caltransRoad.ts`, `server/index.mjs` `/api/chain-controls` |
| Utah | UDOT Traffic Developer API: road condition and restriction per segment | Built; goes live when `UDOT_API_KEY` is set on the server. Until then riders see "Utah road reports (UDOT) are not connected yet." Closures are not read. | `providers/live/udotRoad.ts`, `server/index.mjs` `/api/udot-road-conditions` |
| New Mexico | NMDOT | Not connected: no published API (see below). Riders see "New Mexico road reports are not connected yet." | `providers/live/roadReports.ts` |
| Nevada roads on Tahoe approaches (SR-431 Mt. Rose Highway, NV-207 Kingsbury Grade) | none | No source; Caltrans covers only the California side of the Tahoe basin. | |

Each corridor is sent to one agency (`roadReports.ts`). An agency that fails
makes only its own corridors unavailable; rankings keep the plain route
estimate. Drive times are the app's own estimate (`providers/live/estimateTraffic.ts`),
labelled Estimate and "Not live traffic". Google Routes is not called by
default.

## Known gap: Caltrans closures are excluded

Caltrans `ROAD CLOSED` points are **not used**. In the live feed they are
seasonal pass gates that close the road beyond a ski area (SR-4 "Mount Reba
Road - Ebbetts Pass" above Bear Valley, SR-108 "Snow Park - Sonora Pass" above
Dodge Ridge), and the data does not say which side of the point is closed.
Reading them as closures would wrongly drop those mountains.

The consequence: **a genuine closure on a California approach is not reflected
in rankings or drive estimates.** The Caltrans road-report line therefore says
"Chain controls only. Closures are not included." next to the report, and
"No chain controls are in effect" is never shown as an open, clear or safe
road. Closing this gap needs a closure source that says which segment is
closed (for example Caltrans lane-closure data, LCS), checked against its own
terms first.

## Permissions evidence

### Caltrans (CWWP2): published permission

- Chain-control documentation, cwwp2.dot.ca.gov/documentation/cc/cc.htm: the
  files "are available for integration into your application and are available
  via the HTTPS protocol. There is no charge for the use of this data." It
  directs readers to the Conditions of Use.
- Conditions of Use, dot.ca.gov/conditions-of-use (dated July 19, 2021):
  "information presented on this website, unless otherwise indicated, is
  considered in the public domain. It may be distributed or copied as permitted
  by law. However, the California Department of Transportation does make use of
  copyrighted data (e.g., photographs) which may require additional permissions
  prior to your use." It also disclaims any warranty of accuracy.
- Not stated: rate limits, attribution. POW NOW names Caltrans on every report
  anyway. Camera images are not used.

### CDOT / COtrip: not yet confirmed

- Access is by a free API key registered at data.cotrip.org (`COTRIP_API_KEY`).
- No public licence text could be read: the COtrip terms and disclaimer pages
  render empty outside a browser session, and data.cotrip.org has no public
  documentation page. The applicable terms are most likely the ones accepted
  when the key was registered.
- Not confirmed: public display, future monetization, attribution, caching,
  rate limits, required disclaimers. POW NOW names CDOT on every report.

#### What the feed actually holds

Read from production with the server-side key on 2026-12-30, about 02:18 to
02:40 UTC (a weekday evening). `https://data.cotrip.org/api/v1/<collection>`,
each a GeoJSON FeatureCollection. Records come 100 to a page; the next page's
offset is in a `next-offset` response header written as `b'...'`, and `None`
on the last page. Every page has to be read: until this was found the app saw
the first 100 of 198 road-condition sections, which left out Berthoud Pass,
I-70 from Frisco to the tunnel and from Empire to Floyd Hill, and most of
US 285.

| Collection | Records (I-70) | Fields used or useful | Freshness seen | Gaps |
|---|---|---|---|---|
| `destinations` (travel times) | 133 (53 usable I-70 stretches) | `name`, `travelTime` (seconds), `lastUpdated`, `segmentParts[]` {`route` "I-70E", `startMarker`, `endMarker`} | each stretch updated about every 5 minutes; 1 to 6 minutes old when read | Nothing west of Vail, nothing on US 40, US 6 or CO 9. Some I-70 records end on another road (the airport, E-470), whose markers are not I-70's; those are dropped |
| `roadConditions` | 198 on 2 pages | `routeName` (no direction), `name`, `primaryMP`, `secondaryMP`, `currentConditions[]` {`conditionDescription` "3 - dry", "9 - icy spots", `updateTime`, `sourceType`} | sections updated by hand, 2 to 16 hours old when read | `sourceType` `NDFD` entries are forecast text, not reports; skipped |
| `incidents` | 8 statewide | `type`, `direction`, `startMarker`, `endMarker`, `laneImpacts[]`, `startTime`, `estimatedClearTime`, `travelerInformationMessage` | minutes | includes non-events such as "MEXL Open" |
| `weatherStations` | 171 (79) | `marker`, `direction`, `communicationStatus`, `lastUpdated`, `sensors[]` {`type`, `currentReading`} | minutes | not used |
| `signs` | not used | `displayStatus`, `messageText`, `marker`, `activationTime` | | free text for drivers, not data |
| `plannedEvents` | 140 (23) | `startMarker`, `endMarker`, `schedule[]`, `laneImpacts[]`, `project` | | not used |

Not seen: a busy weekend, so how the travel times behave in a jam is not yet
known; and CDOT's own published update intervals, which could not be found.

### UDOT: permitted by published terms; waiting on a key

- udottraffic.utah.gov/developers/doc: "The REST API enables developers to
  access essential data on the UDOT Traffic website ... This API enables
  developers to create mobile traffic apps for UDOT Traffic." Requires a
  registered account and a free Developer API key (self-service, no approval
  step published); "Throttling is enabled. Ten calls every 60 seconds."
- Endpoint used: `GET /api/v3/get/roadconditions?key=...&format=json`
  (udottraffic.utah.gov/help/endpoint/roadconditions): Id, RoadwayName,
  RoadCondition, WeatherCondition, Restriction, EncodedPolyline, LastUpdated.
- Disclaimer, udottraffic.utah.gov/about/disclaimer: "Traveler information is
  provided by UDOT as a public service. Information is published
  automatically; accuracy or timeliness cannot be guaranteed. ... Those relying
  on the abovementioned information do so at their own risk."
- How POW NOW complies: one upstream call per 5 minutes (well under 10 a
  minute), served to every rider from that copy; the key stays on the server
  and is redacted from every error; each report is attributed to UDOT, shows
  when it was checked and links udottraffic.utah.gov.
- How it reads the data: a restriction naming chains, traction devices or
  4WD is chain law; a road condition naming snow, ice, slush or frost is
  snow-packed; wet is wet; anything else is shown in UDOT's words and changes
  nothing. Closures are not inferred ("Road surface and restrictions only.
  Check UDOT for closures."). A good report older than 6 hours is ignored.
- Not yet verified against live data: the exact Restriction and RoadwayName
  wording UDOT uses on the canyon roads. Check the first live responses after
  the key is set; segments it cannot place fall back to "No road report".
- Unresolved, not blocking: no licence, commercial-use or caching terms are
  published. Reevaluate before monetization.

### NMDOT: no published API; not connected

- nmroads.com is NMDOT's traveler site (built by Real Time Solutions, Inc.).
  Its map loads data from an internal, undocumented endpoint
  (`RealMapWAR/GetCachedObject`); there is no developer page, API key,
  documentation or data terms, only a site disclaimer. dot.nm.gov's Maps page
  points travelers to NMRoads and says "some data may be incomplete or
  outdated."
- An undocumented internal endpoint is not a published API, so it is not used.
- Next step: ask NMDOT whether a feed exists for third-party apps
  ([`agency-inquiries.md`](agency-inquiries.md)). This is the one road source
  that needs an agency contact.

### Google Maps Platform (Routes API)

- Not used by default since estimate-first (PR #54). Rankings never call
  Google.
- "Check live traffic" (`POST /api/live-check`, `ui/components/LiveTrafficCheck.tsx`):
  only when a rider taps it under the winner of today's ranking. One Compute Routes call per
  contender, at most 3: the pick, plus rivals whose uncertainty band reaches
  it (`engine/liveCheck.ts`, ported from Track B). Each is timed at its
  planned departure if that is still ahead, otherwise leaving now. The calls
  come out of the existing Today pool (`ROUTES_DAILY_BUDGET`, unchanged),
  through the same all-or-nothing reservation, breaker and fail-closed store;
  Preview spends nothing. One check per rider every 3 minutes, held in the
  shared store under a daily one-way hash of the IP (never the IP).
- "Check live traffic home" (`ui/components/LiveTrafficHome.tsx`) is the same
  endpoint, pool, breaker, 3-minute limit and 3-call maximum, run from a
  mountain to the rider's home: leaving now, and up to two later times with
  `departureTime`. Later times are labelled "Google prediction". The answer
  lives in the open page and is stored nowhere, and the home end is rounded to
  about a kilometre before it is sent. The billing tier does not change:
  Google's Routes billing page puts `TRAFFIC_AWARE` requests in Compute Routes
  Pro, which every call here already was, and does not list `departureTime`
  as a trigger for a higher one (checked December 2026).
- The live times sit beside the estimates with the Google Maps logo and "not
  saved. Rankings still use estimates." They never re-rank, and nothing
  derived from them is stored or aggregated.
- Caching: Maps Platform Terms 3.2.3(b) and Routes API Service Specific Terms
  20.3 allow caching latitude and longitude only. Nothing from Google is cached.
- Non-Google maps: Service Specific Terms 20.2 and ToS 3.2.3(e). The map never
  shows Google content.
- Attribution: developers.google.com/maps/documentation/routes/policies,
  "attribution, including the Google logo, is required if not displayed on a
  Google Map." The official Google Maps logo is shown wherever Google drive
  times appear (PR #53).
- Unresolved: whether aggregate statistics derived from Google responses count
  as caching. No Google-derived validation runs until this is settled.

#### Google refused Production's key (November 29 to December 29, 2026, fixed)

Fixed on December 29, 2026: the owner replaced Production's key, and the first
call with it was answered. What was wrong with the old key or its project was
never confirmed. If it happens again, start here.

What was known:

- Every call got `403 PERMISSION_DENIED`, "The caller does not have
  permission", with no reason and no details. Google documents no cause for
  exactly that answer.
- It is not a missing, invalid, deleted or restricted key, a disabled API or
  switched-off billing: each of those has its own reason code, and the missing
  and invalid ones were tried against Google and compared (PR #66, and again December 29).
- So Google recognises the key and refuses the project or identity behind it.
  Likely causes, none confirmed: a project that is suspended or in trouble
  with billing; a "Maps Demo Key", whose daily limit Google may set to zero
  without notice; or a key tied to a service account without a role.
- Production's key was last saved on September 9 and Preview's on September
  29. If a newer key was made then, Production did not get it until December 29.

What the server does about it: the refusal opens the breaker, and `secondOpinion`
(`server/index.mjs`) asks Google twice more with the same key, a route without
traffic and one old-style geocode, and logs both answers with the key removed.
Search the Vercel log for `second opinion`. That happens at most about once a day. While Google is
refusing, `GET /api/live-check` says so and the app does not draw the live
traffic buttons.

What the owner does, in Google Cloud and Vercel only (a key never goes in a
chat, an issue or a commit):

1. In Google Cloud, choose the project the key belongs to. If the page shows a
   suspension, a billing warning or a demo project, that is the cause.
2. Under Billing, link an active billing account to the project.
3. Under APIs & Services, Library, enable **Routes API**.
4. Under APIs & Services, Credentials, create a new API key in that project.
   API restrictions: Routes API only. Application restrictions: none, since
   Vercel's addresses change; the restriction to one API and the quota are what
   protect it. Leave it unlinked from any service account.
5. Under Routes API, Quotas, set ComputeRoutes requests per day to 200. The
   app's own ceiling is 190.
6. In Vercel, Settings, Environment Variables, replace `GOOGLE_ROUTES_API_KEY`
   for **Production** only, then redeploy.

The app notices by itself. A new key is not held to the old key's refusal, and
the same key is tried again after midnight Pacific. Either way the next tap
sends a single call, and one good answer turns the feature back on. A used-up
quota is the project's, so it still waits for midnight.

### US Census Bureau geocoder (street addresses)

- A free public service of a US federal agency, no key
  (geocoding.geo.census.gov/geocoder). `POST /api/places` sends it a street
  address a rider typed, once per lookup, with nothing that says who typed it.
  The answer goes to that rider's device and is not cached, logged or stored
  on the server.

### Open-Meteo (weather and snowfall)

- Terms: open-meteo.com/en/terms, "Non-Commercial Use": "Less than 10'000 API
  calls per day, 5'000 per hour and 600 per minute. You may only use the free
  API services for non-commercial purposes. You accept to the CC-BY 4.0
  licence". Non-commercial examples it gives: "Private or non-profit websites
  or apps that do not have subscriptions or advertising"; tip jars are allowed.
  Subscriptions or ads are commercial and need a paid plan
  (customer-api.open-meteo.com, same query, an API key).
- "Rate limits are applied by IP addresses and application. If you are using
  providers like Vercel, Netlify, Render, or Google Sheets you might be
  rate-limited earlier then expected." The proxy shares Vercel's egress
  addresses, which is why it backs off after a 429 and serves the last good
  copy, and why the browser keeps a direct fallback.
- Counting (open-meteo.com/en/pricing): more than 10 variables or more than
  two weeks of data for one location count as several calls, fractionally.
  Each location in a multi-location request counts on its own. A forecast
  point (11 variables, 7 past + 7 forecast days) is 1.1 calls; 23 days, 1.8.
  A base or summit point (3 variables) is at most 1, and so is a place on the
  road (3 variables, days 0 to 5 only).
- Caching: the data is CC BY 4.0, which allows redistribution with credit.
  The proxy keeps one copy per point (`weather_cache`, `server/weather.mjs`).
- Stored history: CC BY 4.0 also covers keeping copies. Production records
  each forecast point's forecast as issued (`forecast_snapshots`,
  docs/historical-record.md), read from the same shared copy, so it adds no
  refresh beyond the windows above.
- Attribution: "Weather & snowfall: Open-Meteo · CC BY 4.0, converted to US
  units and summarized" under "Where the data comes from", linking to both.
- Town and ZIP lookup: the same terms cover its geocoding API
  (geocoding-api.open-meteo.com), whose places come from GeoNames, CC BY 4.0.
  `POST /api/places` sends it the town or ZIP a rider typed, once per lookup,
  and keeps nothing.
- Freshness: NOAA's GFS and RRFS, the North American models, update every hour
  (open-meteo.com/en/docs). A forecast reads LIVE for 90 minutes after Open-Meteo
  answered (180 for a future day), STALE after.

### NRCS SNOTEL (measured snowpack)

- Source: the NRCS National Water and Climate Center's Air and Water Database
  REST API, `wcc.sc.egov.usda.gov/awdbRestApi/services/v1` (`/data` and
  `/stations`). No key, no registration.
- Terms: USDA's site policy, usda.gov/policies-and-links: "Information
  presented on the USDA website is considered public information and may be
  distributed or copied. Use of appropriate byline/photo/image credits is
  requested." SNOTEL is collected and published by NRCS, a USDA agency, so
  the readings are US Government work (17 U.S.C. 105). Read 2026-12-05.
- Attribution: every reading names the station and says "NRCS SNOTEL
  station, not the resort's own snow stake", linking the station's NRCS page.
- CORS: as of 2026-12-05 AWDB answers with `access-control-allow-origin: *`.
  The browser still goes through the proxy, which batches every station into
  one upstream request and shares the answer with every rider.
- Reliability: AWDB normally answers a 33-station batch in 1 to 3 seconds
  (probed from outside Vercel, 2026-12-05). It has also failed to answer
  within 6 seconds for at least half a minute (production, 2026-12-05 08:52
  UTC), was down from 20:05 UTC that day until after 03:42 UTC the next, and
  timed out again around 11:35 UTC on 2026-12-06 (details in
  historical-record.md).
  `server/snotel.mjs` gives the data request 10 seconds, keeps station
  metadata for a day, logs each failure, and fills each station NRCS does not
  answer for with its newest saved reading (this instance's memory or the
  stored observations in Neon), marked stale. After a failure NRCS is not
  asked again for 3 minutes, then by one request at a time that waits 3
  seconds at most. Serving stored readings is covered by the same
  storage basis as recording them (USDA site policy, above).
- Values carry NRCS quality flags (`qcFlag`, `qaFlag`) when asked for; most
  recent days are provisional and can be revised.
- Stored history: Production records each mapped station's daily depth, SWE,
  accumulated precipitation and temperature with those flags
  (`snow_observations`, docs/historical-record.md), twice a day. Every mapped
  station reports on fixed UTC-8 (checked for all 33, 2026-12-05).

## Caching and request volume

| Source | Server | CDN | Browser | Upstream requests |
|---|---|---|---|---|
| CDOT road reports | 5 min (`ROAD_CACHE_TTL_SECONDS`, shared via Vercel KV when set) | `s-maxage=300, stale-while-revalidate=75` | 5 min | 3 calls (2 pages of roadConditions, 1 of incidents) per 5 min per warm instance |
| CDOT travel times | 2 min | `s-maxage=60` | 2 min; a time older than 20 min is not shown or used | 2 pages per 2 min per warm instance |
| Caltrans | 5 min (same setting) | same | 5 min | 7 district files per 5 min per warm instance at most |
| UDOT | 5 min (same setting) | same | 5 min | 1 call per 5 min per warm instance at most; 0 without a key |
| Open-Meteo | one copy per point: 1 hour for today through day 5, 2 hours for days 6 to 14, kept in memory and the shared `weather_cache` table; a stale copy up to 6 hours old when Open-Meteo fails | `s-maxage=300` on an all-fresh answer, none otherwise | 10 min (today), 30 min (another day) | per point per window, whoever asks: a cold Denver Today is 1 request covering 28 forecast points and 2 covering 56 base and summit points; warm, 0 |
| SNOTEL | 30 min per station set; station metadata 24 hours; when NRCS fails, each station's newest saved reading (memory or Neon), never re-cached by the CDN | `s-maxage=1800` on a fresh answer, none on a saved one | 30 min; 2 min for a saved one | 2 calls (data, metadata) per 30 min per warm instance at most; metadata once a day |
| Google Routes | never cached (`no-store`) | none | none | 0 on the default path; at most 3 per rider tap, one tap per rider per 3 minutes, capped by `ROUTES_DAILY_BUDGET` (150 Today + 40 Plan) |

The cached road data is the agencies' own public reports, used to show the
current report; nothing is stored beyond these windows. The historical record
keeps only Open-Meteo and SNOTEL data, plus POW NOW's own recommendation
numbers with each feed's status (docs/historical-record.md). It can also keep
CDOT's travel times, behind `CORRIDOR_HISTORY_ENABLED`, which is off until
CDOT's storage terms are confirmed.

## Usual traffic on I-70

`data/corridorProfiles/i70Mountain.ts` holds the usual delay at Floyd Hill,
Idaho Springs, Georgetown, the Eisenhower Tunnel and Vail Pass, by direction,
for a weekday, Friday, Saturday, Sunday and each part of a holiday weekend.

- **The hours are published.** Each comes from a CDOT report or travel
  advisory, cited beside it in the code with what it says.
- **The minutes are POW NOW's estimate.** CDOT publishes volumes, speeds and
  travel-time indexes, not minutes lost at each place. The sizes are set so a
  Saturday's drive up lands inside CDOT's published C-470 to Copper times (75
  to 85 minutes), and are labelled Estimate wherever they are shown.
- **Midweek has no rush**: CDOT's corridor study found no congested hours on
  winter weekdays.
- Every other highway keeps the earlier generic rush curve, an estimate with
  no published source.

CDOT's reports are cited, not copied. The GoI70 weekend forecast and COtrip's
cameras are not read.

## The travel outlook

One read per mountain per day, for each direction, at the times the plan makes
the drive (`engine/outlook.ts`). The worse direction governs. Every line names
its evidence: Live, Forecast, Typical pattern or Unavailable, with source and
time. "Favorable" describes delay and conditions. It never says a road is safe,
clear or open.

| State | What it takes |
|---|---|
| Avoid travel | an official closure of every route in that direction, about now; or an NWS warning in force on the drive whose own words advise against travel |
| High risk | a closure on the way home that is hours off; a blizzard, ice storm, high wind or snow squall warning; a winter storm warning saying travel may be impossible; a forecast past the high line; CDOT timing the highway 45 minutes or more over an empty road |
| Elevated risk | the usual road closed with another way open, which the drive time then takes; a chain or traction law, or snow on a fifth of the reported miles, for a drive in the next two hours; a winter storm warning or advisory; a forecast past the elevated line; CDOT timing it 20 minutes over; or a usual pattern 25 minutes over |
| Not enough data | no drive time, no forecast or fresh report for the road, a gap in the forecast of more than two hours of driving, or a day more than five days out |
| Favorable | none of the above, with a drive time and a forecast (or a road report under six hours old) for that direction. A usual pattern alone is never enough |

The lines are POW NOW's own judgement, in `config/outlook.ts`, held by
`engine/outlook.test.ts`: snow at 0.3 and 1 inch an hour, 1 and 3 inches over
the three hours before the rider passes, gusts of 45 and 60 mph, visibility of a
mile and a quarter mile. Visibility counts only while snow is falling: over the
60 days to December 29, 2026 the model put these places in cloud about one
daytime hour in thirteen, and at the four places checked no snow fell in about
six of every seven of those hours.

- **Weather on the road** comes from six places in the I-70 profile: Floyd Hill,
  Georgetown, both sides of the Eisenhower Tunnel, Vail Pass and Berthoud Pass.
  Each is read at the hour the rider passes it. Drives with no such places are
  read at the mountain only, and say so.
- **This morning's road report is not this afternoon's road.** It counts fully
  for a drive starting in the next hour, fades out by three hours, and the
  forecast takes its place, in the outlook and in the estimated drive time.
- **NWS alerts** (public domain) are also read for those places, from the
  browser, cached five minutes. A warning is matched to the clock at the place.
- **The score reads it once, as the `roads` factor.** Weather, warnings, road
  reports and closures on each leg set it; the worse leg counts for about two
  thirds, whichever way it is. Slow traffic is left out there, because the
  drive's minutes and the traffic factor already charge for it. High risk also
  caps the score at 6.4, the cap every serious risk shares, and Avoid travel at
  4.5.
- **Leave home and head home windows** (`engine/windows.ts`) add no source. They
  are the plan's own drive estimates at other times, and carry its Estimate tag.

## When should I leave

`engine/headHome.ts` adds no source. It reads the same return curve, outlook,
CDOT travel time and road report as a plan, from now to 9 PM.

- **Live means the stretch CDOT times**, now. The rest of the drive, and every
  later departure, is the usual pattern and the forecast, and is tagged so.
- **Arrival ranges** are allowances we chose: 5% early to 15% late with a live
  highway time, 8% to 25% without, 15% more when the outlook has a concern.
  They have not been checked against real drives.
- **Closed or warned:** a CDOT closure on the way home, or an NWS warning that
  says not to travel, replaces the answer. No departure is suggested.
- **No road report** is said. It never reads as no closures.
- **Location** is requested on tap, compared with the mountain list on the
  device, and neither stored nor sent.
- **Links only:** COtrip and the GoI70 weekend forecast (I-70 Coalition) are
  linked from the corridor's config. Nothing is read or copied from GoI70.

## Rate limits

| Source | Published limit | POW NOW's rate |
|---|---|---|
| CDOT | not known | under 2 calls a minute per instance, all feeds together |
| Caltrans | none stated | 7 calls per 5 minutes per instance |
| UDOT | 10 calls per 60 seconds per key | 1 call per 5 minutes per instance |
| Open-Meteo (free tier) | under 10,000 calls a day, 5,000 an hour, 600 a minute, per IP and application | worst case, every mountain's every forecast kept warm all day: 217 calls an hour for today through day 5 (68 forecast points × 1.1, 136 base and summit points × 1, 6 places on the road × 1) and 259 every two hours further out, about 8,300 a day; a cold burst of everything at once is 476, under 600 a minute |
| NRCS AWDB | none published | at most 2 calls per 30 minutes per instance |
| Google Routes | 3,000 queries a minute per project; Compute Routes Pro billed per request (5,000 free a month, then $10 per 1,000) | 0 by default; rider-initiated checks only, within the daily ceiling |

## Accuracy: simulated only

Every accuracy figure in this repository (README, PR descriptions,
`src/engine/estimateEval.test.ts`, and the unmerged Track B contender evaluation) compares
rankings against the **demo traffic model**, a simulation that shares structure
with the route estimate. They are simulation results, not real-world
validation. No real-world validation has been run, and none using Google
responses will run until the statistics question above is resolved.

## Open permissions, in one place

None of these blocks a live feed under the gate above. All must be
reevaluated before monetization.

1. CDOT: the terms accepted with the data.cotrip.org key (display, monetization,
   attribution, caching, storage, rate limits, disclaimers). Read them in the
   data.cotrip.org account; no public copy exists.
2. UDOT: no published licence or caching terms beyond the API documentation
   and disclaimer.
3. NMDOT: blocking for New Mexico only: no published API. Needs contact.
4. Caltrans: optional confirmation that chain-control status carries no
   third-party copyright.
5. Google: whether derived aggregate statistics count as caching. No
   Google-derived validation until settled.
6. Open-Meteo: the free API is for non-commercial use only. Subscriptions or
   advertising would need a paid plan.

Draft inquiries to each agency: [`agency-inquiries.md`](agency-inquiries.md).
