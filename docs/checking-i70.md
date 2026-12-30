# Checking the I-70 times

POW NOW's drive times are estimates. This is how they are held against the
road, without keeping anything CDOT publishes.

## What is compared

| Number | Kind | Where it comes from |
|---|---|---|
| CDOT's travel time for a stretch, "C-470 to Vail" | **Observation** | COtrip `destinations`, through `/api/travel-times`, at most 20 minutes old |
| What POW NOW would have said 30 or 60 minutes earlier | **Forecast** | that earlier observation, fading into the usual pattern over 90 minutes (`withReading`) |
| The usual pattern | **Estimate** | `src/data/corridorProfiles/i70Mountain.ts`: published rush hours, and delay sizes that are our own |
| "Same as now" and an empty road | For comparison | if the app does not beat these, it is not helping |

Only stretches a Denver rider's trip actually reads are checked, by the same
functions the app calls (`src/validation/corridorCheck.ts`). It checks highway
stretches. The rest of a door to door drive has no free observation to check
against, and Google's times are never used for this.

## What comes out

Average miss, which way it leans, the worst miss and the share within 10
minutes: overall, in the usual rush hours, with snow or a traction law
reported, and with a closure reported. Then whether the rush came when the
pattern says it does, by hour and direction.

Those are POW NOW's errors. CDOT's own times are held in memory, never written
to a file, a log or the summary, and end with the run.

## Running it

- **By itself:** the "Check I-70 times" workflow watches 5:23 to 10:53 a.m. and
  12:38 to 6:08 p.m. Mountain standard time on Fridays, Saturdays, Sundays and
  holiday periods, November to April, every 15 minutes. From
  mid-March, on daylight time, both start an hour later by the clock. GitHub
  may start any of them late. Results are in each run's summary on the Actions
  tab.
- **Now:** Actions, "Check I-70 times", Run workflow. Or
  `npm run check:i70 -- --hours 3`. Stopping it early still prints the report.
- **Cost:** none on GitHub for a public repository. On the live site, two
  requests every 15 minutes, answered from the caches riders share.

## Using it

One Saturday is one Saturday. Change a rush's hours or size only when several
of the same kind of day agree, say so in the commit, and check that:

- in the usual rush hours the pattern beats an empty road;
- 30 and 60 minutes ahead, POW NOW beats "same as now";
- "Came unexpected" hours are not the same hours every week.

Until several weekends have run, no accuracy claim belongs in the app.

## First run

Tuesday, December 29, 2026, 8:54 p.m., quiet road, 8 stretches: the usual
pattern was 2.1 minutes off on average, 7 at worst. That checks the empty-road
speed and nothing about a rush, snow or a closure.
