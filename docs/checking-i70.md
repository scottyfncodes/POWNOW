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

Each report also names the kind of day and any holiday, and sets every hour
beside what was going on:

| Beside each hour | Kind | From |
|---|---|---|
| Snow or a traction law, crashes, closures, shut lanes, the express lane open | Reported by CDOT, as counts only | the road report the app already reads |
| Snow over the last 3 hours and gusts, at the worst of the corridor's high points | **Forecast**, never a measurement | Open-Meteo, through `/api/weather` |
| Winter storm and other warnings | Issued by the NWS | `api.weather.gov` |

A source that does not answer is written as unknown, never as quiet. Two things
in the same hour are not proof that one caused the other.

The travel errors are POW NOW's own. CDOT's own times are held in memory, never written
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
  CDOT requests and one for weather every 15 minutes, answered from the caches
  riders share.

## Using it

One Saturday is one Saturday. Change a rush's hours or size only when several
of the same kind of day agree, say so in the commit, and check that:

- in the usual rush hours the pattern beats an empty road;
- 30 and 60 minutes ahead, POW NOW beats "same as now";
- "Came unexpected" hours are not the same hours every week.

Until several weekends have run, no accuracy claim belongs in the app.

## What the first runs showed

Six runs over Wednesday December 30, Thursday December 31, 2026 and Friday
January 1, 2027, 8 to 10 stretches each. Typical miss, in minutes:

| | Usual pattern | 30 min ahead: POW NOW / same as now | 60 min ahead: POW NOW / same as now |
|---|---|---|---|
| December 30, afternoon | 9.3 | 4.1 / 2.9 | 6.7 / 4.5 |
| December 30, evening | 3.2 | 1.5 / 1.7 | 1.9 / 2.2 |
| December 31, afternoon | 9.5 | 4.5 / 1.6 | 7.8 / 2.5 |
| December 31, evening | 3.2 | 1.7 / 1.4 | 2.3 / 2.0 |
| January 1, afternoon | 4.0 | 2.5 / 2.0 | 3.6 / 2.5 |
| January 1, evening | 2.4 | 1.5 / 1.7 | 1.8 / 2.4 |

- **The rush home was overstated on all three afternoons:** in the usual rush
  hours the pattern said 18, 26 and 9 minutes too long. Three days of one kind
  agree, so a Monday to Friday inside the Christmas break is now its own kind
  of day (`holiday-midweek`) with about a third of the eastbound delay. Weekend
  and long-weekend sizes are untouched: nothing here measured them.
- **"Same as now" beat POW NOW on those afternoons** because the pattern it
  faded toward was too big. The 90 minute fade stays until it is checked
  against the corrected pattern.
- **Not checked yet:** an ordinary Saturday or Sunday, and a storm.

Saturday January 2, 2027, the first morning drive up, 7:46 to 9:16 a.m., 8
stretches, 56 checks. Typical miss: usual pattern 8.9 minutes, POW NOW 30
minutes ahead 2.4, 60 minutes ahead 4.3, an empty road 3.4.

- **The westbound rush did not come.** In its usual hours the pattern said 19
  minutes too long, while an empty road was within 3. Nothing came unexpected.
- **Nothing is changed for it.** One holiday Saturday is one day, it began after
  the earliest rush hours, and no new snow had fallen for a week. Weekend
  sizes wait for ordinary Saturdays and Sundays.

GitHub starts the morning run 5 to 7 hours late, after the drive up is over.
"Run workflow" starts at once, so for January 2027 a Claude scheduled task
starts a 5.5 hour run at 5:14 a.m. every Saturday and Sunday. It only observes:
the whole month is summarised on January 31, and nothing is changed before that
on the strength of one day.

Every drive time on the card is therefore shown as a span (`driveRange` in
`engine/plan.ts`): the short end keeps a quarter of the expected delay, the
long end half as much again.

## Drives from an address

A typed address or a GPS fix has no observation to check against, so it is
checked against the drives researched for the cities. Hide a city, treat it as
an address, and compare with its researched times:

| | Straight-line estimate (before) | `addressRoutes` |
|---|---|---|
| Front Range, drives under 3 hours (52) | 15.5 min typical miss, 54 worst | 8.6 min, 47 worst |
| Every city and mountain (235) | 28.8 min, 133 worst | 13.2 min, 86 worst |

An address inside a researched city now lands within 2 minutes of that city's
own time. Before, a downtown Denver address and "Denver" disagreed by up to 24.

## First run

Tuesday, December 29, 2026, 8:54 p.m., quiet road, 8 stretches: the usual
pattern was 2.1 minutes off on average, 7 at worst. That checks the empty-road
speed and nothing about a rush, snow or a closure.
