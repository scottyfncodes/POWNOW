# Agency data-use inquiries (drafts)

Under the published-terms gate (see
[`data-sources-and-permissions.md`](data-sources-and-permissions.md)) only the
NMDOT inquiry is needed to proceed; the others are optional clarifications,
worth sending before any monetization. Fill in the bracketed parts. Each recipient was read from the
agency's own contact page on 2026-11-29 (source given under each).
Track replies in [`data-sources-and-permissions.md`](data-sources-and-permissions.md).

---

## CDOT (Colorado)

**Send via:** CDOT Service Hub, "Travel Alerts & Road Conditions (COtrip)"
form: https://servicehub.colorado.gov/cdot?id=pblc_cdot_case&sys_id=f9d5d1dd97c88b103c45ff2ad053afc9
(linked from codot.gov/topcontent/contact-cdot). CDOT publishes no email for
COtrip data; the form opens a case.

**Subject:** Terms for displaying COtrip road data in a free public app

Hello,

I run POW NOW ([pownow.vercel.app](https://pownow.vercel.app)), a free web
app that helps skiers choose a mountain for the day. It uses a registered
data.cotrip.org API key to read the `roadConditions` and `incidents` feeds and
shows riders the reported condition on their route (for example "CDOT: chain
law in effect"), attributed to CDOT.

Could you confirm, or point me to the terms that cover:

1. Displaying this data publicly in a free app.
2. Whether that permission continues if the app later carries ads or a paid tier.
3. Any required attribution wording or logo.
4. Caching: we hold the statewide feed for 5 minutes on our server and CDN
   before refreshing. Is that acceptable, and is there a maximum?
5. Rate limits per key, and whether a production app needs separate approval.
6. Any disclaimer you require us to show riders.

Thank you,
[Name]
POW NOW

---

## UDOT (Utah)

**Send via:** UDOT Traffic contact form, Comment Type "Question":
https://udottraffic.utah.gov/contact (UDOT Traffic Operations Center,
801-887-3710 administration). UDOT publishes no email address there.

**Subject:** Permission to show UDOT Traffic API data in a free public app

Hello,

I run POW NOW ([pownow.vercel.app](https://pownow.vercel.app)), a free web
app that helps skiers choose a mountain for the day. I would like to show
riders UDOT's current road conditions and restrictions (and possibly the
forecasted road weather) for the canyon roads to Utah ski areas, attributed to
UDOT. I have read the Developer API documentation and the site disclaimer but
could not find licence terms.

Could you confirm, or point me to the terms that cover:

1. Displaying UDOT Traffic API data publicly in a free app.
2. Whether that permission continues if the app later carries ads or a paid tier.
3. Any required attribution wording.
4. Caching: we would fetch once every few minutes on our server and serve all
   riders from that copy, rather than calling the API per rider. Is that
   acceptable?
5. Whether the documented limit of ten calls per 60 seconds applies per key,
   and whether a production app can request more.
6. Any disclaimer you require us to show riders.

Thank you,
[Name]
POW NOW

---

## NMDOT (New Mexico)

**Send to:** NMDOT.Constituentservices@dot.nm.gov (NMDOT Constituent
Services, listed at https://www.dot.nm.gov/contact-us/; main line 505-795-1401).
They route inquiries; ask them to forward to the NMRoads team.

**Subject:** Road-condition data for a free ski-trip app

Hello,

I run POW NOW ([pownow.vercel.app](https://pownow.vercel.app)), a free web
app that helps skiers choose a mountain for the day, including Taos, Ski Santa
Fe, Red River, Angel Fire, Sipapu, Pajarito and Ski Apache. I would like to
show riders NMDOT's reported road conditions, closures and chain or traction
requirements on the routes to those areas, attributed to NMDOT.

Could you tell me:

1. Whether NMDOT publishes this data through an API or feed for third-party apps.
2. Whether it may be displayed publicly in a free app, and whether that
   continues if the app later carries ads or a paid tier.
3. Any required attribution wording.
4. Whether caching for a few minutes on our server is acceptable.
5. Any rate limits or registration required.
6. Any disclaimer you require us to show riders.

Thank you,
[Name]
POW NOW

---

## Caltrans (California)

**Send to:** open.data@dot.ca.gov (Caltrans Enterprise Data Governance,
CTDATA), cc Traffic@dot.ca.gov (Traffic Operations, 916-654-2366). Both are
listed at https://dot.ca.gov/contact-us; the CWWP2 portal links there.

**Subject:** Confirming use of CWWP2 chain-control data in a public app

Hello,

I run POW NOW ([pownow.vercel.app](https://pownow.vercel.app)), a free web
app that helps skiers choose a mountain for the day. It reads the CWWP2
chain-control files (districts 2, 3, 6, 7, 8, 9 and 10) and shows riders the
status on their route in Caltrans' own words, attributed to Caltrans. The
documentation says the files are available for integration at no charge, and
the Conditions of Use place Caltrans content in the public domain unless
otherwise indicated. I would like to confirm a few points:

1. That chain-control status is Caltrans' own data, with no third-party
   copyright.
2. That public display remains fine if the app later carries ads or a paid tier.
3. Whether you prefer a particular attribution wording.
4. Caching: we fetch each district file at most every 5 minutes and serve all
   riders from that copy. Is that acceptable, and is there a rate limit?
5. Any disclaimer you would like shown.
6. Is there a feed that identifies which segment a ROAD CLOSED status applies
   to? We currently leave those points out because the chain-control data does
   not say which side of the point is closed.

Thank you,
[Name]
POW NOW
