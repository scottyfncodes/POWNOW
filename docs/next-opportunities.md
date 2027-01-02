# What could come next

Evaluated January 2027, after the recommendation pass. None of this is built.
Each is judged by one question: does it help a Front Range skier have a better
day, without turning POW NOW into a dashboard?

| | Worth doing | Needs | Main risk |
|---|---|---|---|
| **1. Snowstang and the Eldora bus** | Yes, first | Dated schedules in `data/`, like parking | A stale timetable strands someone |
| **2. Save a plan** | Yes, second | This device's storage only | Becoming a planner |
| **3. Alerts when the plan changes** | After 2 | Web push, a subscription table, a scheduled job | Crying wolf; stored subscriptions |
| **4. Crowd pressure** | Only as named causes | Nothing new | A guess read as a measurement |

## 1. Alternative transportation

Strong because it answers the two things a driver can't fix: I-70 and parking.
For the 2026-27 season CDOT lists Snowstang from Union Station on Saturdays,
Sundays and holiday Mondays from December 12, about $25 round trip, to
Arapahoe Basin, Breckenridge, Copper and Loveland. Coaches leave between about
6:05 and 6:35 AM and head back around 4 PM. RTD's NB route reaches Eldora from
Boulder.

Smallest useful version: one line on the card, "Or take the 6:15 AM Snowstang
from Union Station, $25", only on a date it runs, only for a start near a stop,
and only when the drive is rated elevated or worse, or parking has to be
reserved. Times need a start and end date and a link, and must disappear when
the season's dates run out. No seat count: nobody publishes one.

## 2. Saved plans

Today the app remembers where you start and how you ride, and re-ranks each
time it opens. A saved plan would hold one mountain, one date and the numbers
it was chosen on, in `localStorage`, and reopen with what has moved since:
"Leave 25 minutes earlier than Thursday's plan. Snow is down 2 inches." That
is most of the value of alerts with no account and nothing on a server. One
plan at a time; a list would be a planner.

## 3. Meaningful change alerts

Only four things would change a person's morning: the mountain or the road
closes, the leave-by time moves by 30 minutes or more, the pick stops being
worth it, or a better day appears by a clear margin. Once the evening before and
once before the alarm is enough. It needs web push (on an iPhone, only after the
app is added to the Home Screen), stored subscriptions, a scheduled job and
therefore a decision about infrastructure and privacy. Do saved plans first and
see whether anyone uses them.

## 4. Crowd pressure

There is still no trustworthy live source for lift lines, and live mode shows
none. A 0 to 10 crowd score would be made up. What can be said honestly is the
causes, which are all known: a holiday weekend, a powder Saturday, half the
terrain open, no blackout that day on the big passes. If built, it is those
words ("Expect lines: holiday Saturday, 63 of 226 runs open"), tagged as a
pattern, never a number and never in the score until something measures it.
