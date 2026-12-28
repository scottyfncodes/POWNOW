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
  A base or summit point (3 variables) is at most 1.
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
| CDOT | 5 min (`ROAD_CACHE_TTL_SECONDS`, shared via Vercel KV when set) | `s-maxage=300, stale-while-revalidate=75` | 5 min | 2 calls (roadConditions, incidents) per 5 min per warm instance at most |
| Caltrans | 5 min (same setting) | same | 5 min | 7 district files per 5 min per warm instance at most |
| UDOT | 5 min (same setting) | same | 5 min | 1 call per 5 min per warm instance at most; 0 without a key |
| Open-Meteo | one copy per point: 1 hour for today through day 5, 2 hours for days 6 to 14, kept in memory and the shared `weather_cache` table; a stale copy up to 6 hours old when Open-Meteo fails | `s-maxage=300` on an all-fresh answer, none otherwise | 10 min (today), 30 min (another day) | per point per window, whoever asks: a cold Denver Today is 1 request covering 28 forecast points and 2 covering 56 base and summit points; warm, 0 |
| SNOTEL | 30 min per station set; station metadata 24 hours; when NRCS fails, each station's newest saved reading (memory or Neon), never re-cached by the CDN | `s-maxage=1800` on a fresh answer, none on a saved one | 30 min; 2 min for a saved one | 2 calls (data, metadata) per 30 min per warm instance at most; metadata once a day |
| Google Routes | never cached (`no-store`) | none | none | 0 on the default path; at most 3 per rider tap, one tap per rider per 3 minutes, capped by `ROUTES_DAILY_BUDGET` (150 Today + 40 Plan) |

The cached road data is the agencies' own public reports, used to show the
current report; nothing is stored beyond these windows. The historical record
keeps only Open-Meteo and SNOTEL data, plus POW NOW's own recommendation
numbers with each feed's status (docs/historical-record.md).

## Rate limits

| Source | Published limit | POW NOW's rate |
|---|---|---|
| CDOT | not known | under 1 call a minute per instance |
| Caltrans | none stated | 7 calls per 5 minutes per instance |
| UDOT | 10 calls per 60 seconds per key | 1 call per 5 minutes per instance |
| Open-Meteo (free tier) | under 10,000 calls a day, 5,000 an hour, 600 a minute, per IP and application | worst case, every mountain's every forecast kept warm all day: 211 calls an hour for today through day 5 (68 forecast points × 1.1, 136 base and summit points × 1) and 259 every two hours further out, about 8,200 a day; a cold burst of everything at once is 470, under 600 a minute |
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
   attribution, caching, rate limits, disclaimers). Read them in the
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
