# Road and routing data: coverage, permissions, caching

The record of which outside data POW NOW shows, on what published terms, how
long it is kept, and what is still unconfirmed. Update it whenever a feed is
added, removed or its terms change. Quotes were read from the sources on
2026-11-29.

**Rule:** a feed goes live only on published permission or written
confirmation. The absence of published restrictions is not permission.

## Coverage today

| State | Road reports | Status | Code |
|---|---|---|---|
| Colorado | CDOT / COtrip: surface conditions, chain and traction law, incidents and closures | Live (since before the estimate-first work). Licence terms not yet confirmed: see below. | `providers/live/cotripRoad.ts`, `server/index.mjs` `/api/road-conditions` |
| California | Caltrans CWWP2 chain controls | Live. Chain controls only: no closures, no surface conditions. | `providers/live/caltransRoad.ts`, `server/index.mjs` `/api/chain-controls` |
| Utah | UDOT | Not connected. Riders see "Utah road reports (UDOT) are not connected yet." | `providers/live/roadReports.ts` |
| New Mexico | NMDOT | Not connected. Riders see "New Mexico road reports are not connected yet." | `providers/live/roadReports.ts` |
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

### UDOT: not connected

- udottraffic.utah.gov/developers/doc: a registered account and a Developer API
  key are required; "Throttling is enabled. Ten calls every 60 seconds."
  Resources include current road conditions (with a Restriction field),
  forecasted road weather, mountain passes, events, alerts and snow plows.
- Disclaimer, udottraffic.utah.gov/about/disclaimer: "Traveler information is
  provided by UDOT as a public service. Information is published
  automatically; accuracy or timeliness cannot be guaranteed. ... Those relying
  on the abovementioned information do so at their own risk."
- No licence, redistribution, commercial-use, attribution or caching terms were
  found on public pages. Not connected until confirmed.

### NMDOT: not researched

- No terms reviewed yet. Not connected.

### Google Maps Platform (Routes API)

- Not used by default since estimate-first (PR #54). The budgeted proxy
  endpoint remains for a future, rider-initiated check (not built).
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

## Caching and request volume

| Source | Server | CDN | Browser | Upstream requests |
|---|---|---|---|---|
| CDOT | 5 min (`ROAD_CACHE_TTL_SECONDS`, shared via Vercel KV when set) | `s-maxage=300, stale-while-revalidate=75` | 5 min | 2 calls (roadConditions, incidents) per 5 min per warm instance at most |
| Caltrans | 5 min (same setting) | same | 5 min | 7 district files per 5 min per warm instance at most |
| Google Routes | never cached (`no-store`) | none | none | 0 on the default path; capped by `ROUTES_DAILY_BUDGET` (190 a day) if ever used |

The cached road data is the agencies' own public reports, used to show the
current report; nothing is stored beyond these windows.

## Rate limits

| Source | Published limit | POW NOW's rate |
|---|---|---|
| CDOT | not known | under 1 call a minute per instance |
| Caltrans | none stated | 7 calls per 5 minutes per instance |
| UDOT | 10 calls per 60 seconds per key | not connected |
| Google Routes | 3,000 queries a minute per project; Compute Routes Pro billed per request (5,000 free a month, then $10 per 1,000) | 0 by default |

## Accuracy: simulated only

Every accuracy figure in this repository (README, PR descriptions,
`src/engine/estimateEval.test.ts`, `src/engine/contenderEval.test.ts`) compares
rankings against the **demo traffic model**, a simulation that shares structure
with the route estimate. They are simulation results, not real-world
validation. No real-world validation has been run, and none using Google
responses will run until the statistics question above is resolved.

## Open permissions, in one place

1. CDOT: the terms accepted with the data.cotrip.org key (display, monetization,
   attribution, caching, rate limits, disclaimers).
2. UDOT: licence for public display and caching; whether 10 calls a minute
   applies per key for a production app.
3. NMDOT: everything; no terms reviewed.
4. Caltrans: optional confirmation that chain-control status carries no
   third-party copyright, and whether attribution or a rate limit applies.
5. Google: whether derived aggregate statistics count as caching.

Draft inquiries to each agency: [`agency-inquiries.md`](agency-inquiries.md).
