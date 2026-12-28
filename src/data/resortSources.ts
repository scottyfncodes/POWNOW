/**
 * Where to look for each resort's live operational/pricing data, and where a
 * human can go check it themselves.
 *
 * This is a registry, not code: adding or fixing a resort's source is a data
 * change here, not a new branch in a provider. Every URL is a stable, public
 * page/endpoint a person could open in a browser — nothing here is a scraped
 * selector or an internal API key.
 *
 * Liftie ids follow Liftie's own resort list (github.com/pirxpilot/liftie,
 * `lib/resorts/<id>/`), which uses compact lowercase ids without hyphens —
 * `breck`, not `breckenridge`; `abasin`, not `arapahoe-basin`. An earlier
 * version of this file guessed hyphenated slugs from the mountain ids and
 * every one of them would have 404'd. These were corrected from the Liftie
 * repository's directory listing; the provider still fails safe to
 * `unavailable` if an id turns out not to exist, and never shows a count
 * from the wrong resort because Liftie echoes the resort `name` back and
 * `liftieOperations.ts` records it.
 */
export interface ResortSource {
  /** The resort's own lift-status / mountain-conditions page. */
  officialOpsUrl?: string;
  /** The resort's own ticket-purchase page. */
  officialPurchaseUrl?: string;
  /** Liftie resort id — a third-party aggregator, never the resort itself. */
  liftieSlug?: string;
  /**
   * The resort's own structured lift/trail feed, read through the proxy
   * (`/api/resort-status`). Tried before Liftie. Only feeds that were checked
   * against the live endpoint are listed; see `providers/live/officialResortFeed.ts`.
   */
  officialFeed?: OfficialFeed;
}

/** `mtnpowder`: Alterra's conditions platform, keyed by its numeric resort id. `powdr`: POWDR's day-of-report API, keyed by resort. */
export type OfficialFeed =
  | { kind: 'mtnpowder'; id: string }
  | { kind: 'powdr'; id: 'copper' | 'eldora' | 'snowbird' | 'boreal' | 'soda-springs' }
  | { kind: 'aspen'; id: 'AspenMountain' | 'AspenHighlands' | 'Snowmass' | 'Buttermilk' }
  | { kind: 'boyne'; id: 'br' }
  /** Read from the resort's own lift status page, see server/index.mjs "resort status pages". */
  | { kind: 'vail'; id: string }
  | { kind: 'alta'; id: 'alta' }
  | { kind: 'loveland'; id: 'loveland' }
  /** A lift list read from the resort's own page, see server/markupPages.mjs. A test holds the ids to its keys. */
  | { kind: 'markup'; id: string };

export const RESORT_SOURCES: Record<string, ResortSource> = {
  vail: {
    officialOpsUrl: 'https://www.vail.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
    officialPurchaseUrl: 'https://www.vail.com/plan-your-trip/lift-tickets.aspx',
    liftieSlug: 'vail',
    officialFeed: { kind: 'vail', id: 'vail' },
  },
  'beaver-creek': {
    officialOpsUrl: 'https://www.beavercreek.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
    officialPurchaseUrl: 'https://www.beavercreek.com/plan-your-trip/lift-tickets.aspx',
    liftieSlug: 'beavercreek',
    officialFeed: { kind: 'vail', id: 'beavercreek' },
  },
  breckenridge: {
    officialOpsUrl: 'https://www.breckenridge.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
    officialPurchaseUrl: 'https://www.breckenridge.com/plan-your-trip/lift-tickets.aspx',
    liftieSlug: 'breck',
    officialFeed: { kind: 'vail', id: 'breckenridge' },
  },
  keystone: {
    officialOpsUrl: 'https://www.keystoneresort.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
    officialPurchaseUrl: 'https://www.keystoneresort.com/plan-your-trip/lift-tickets.aspx',
    liftieSlug: 'keystone',
    officialFeed: { kind: 'vail', id: 'keystone' },
  },
  'crested-butte': {
    officialOpsUrl: 'https://www.skicb.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
    officialPurchaseUrl: 'https://www.skicb.com/plan-your-trip/lift-tickets.aspx',
    liftieSlug: 'crested-butte',
    officialFeed: { kind: 'vail', id: 'crestedbutte' },
  },
  'winter-park': {
    officialOpsUrl: 'https://www.winterparkresort.com/the-mountain/mountain-report',
    officialPurchaseUrl: 'https://www.winterparkresort.com/tickets-and-passes',
    liftieSlug: 'winter-park',
    officialFeed: { kind: 'mtnpowder', id: '5' },
  },
  copper: {
    officialOpsUrl: 'https://www.coppercolorado.com/mountain-report',
    officialPurchaseUrl: 'https://www.coppercolorado.com/lift-tickets',
    liftieSlug: 'copper',
    officialFeed: { kind: 'powdr', id: 'copper' },
  },
  purgatory: {
    // Official domain is purgatory.ski (purgatoryresort.com was an earlier
    // unverified guess). The ops page is the resort's conditions/webcams page
    // and the purchase URL is its store's one-day ticket calendar.
    officialOpsUrl: 'https://www.purgatory.ski/mountain/weather-conditions-webcams/',
    officialPurchaseUrl: 'https://store.purgatory.ski/Calendar.aspx?Department=TICKET%3AWIN&Category=VARIABLE&Item=1DAY&Link=Lift+Tickets',
    officialFeed: { kind: 'markup', id: 'purgatory' },
  },
  'wolf-creek': {
    officialOpsUrl: 'https://wolfcreekski.com/wcs-snow-report/',
    officialPurchaseUrl: 'https://wolfcreekski.com/lift-tickets/',
    officialFeed: { kind: 'markup', id: 'wolf-creek' },
  },
  'arapahoe-basin': {
    officialOpsUrl: 'https://www.arapahoebasin.com/mountain/conditions-and-weather/',
    officialPurchaseUrl: 'https://www.arapahoebasin.com/tickets/',
    liftieSlug: 'abasin',
    officialFeed: { kind: 'mtnpowder', id: '93' },
  },
  loveland: {
    officialOpsUrl: 'https://www.skiloveland.com/conditions/',
    officialPurchaseUrl: 'https://www.skiloveland.com/lift-tickets/',
    liftieSlug: 'loveland',
    officialFeed: { kind: 'loveland', id: 'loveland' },
  },
  eldora: {
    officialOpsUrl: 'https://www.eldora.com/the-mountain/mountain-report/',
    officialPurchaseUrl: 'https://www.eldora.com/tickets-passes/lift-tickets/',
    liftieSlug: 'eldora',
    officialFeed: { kind: 'powdr', id: 'eldora' },
  },
  steamboat: {
    officialOpsUrl: 'https://www.steamboat.com/the-mountain/mountain-report',
    officialPurchaseUrl: 'https://www.steamboat.com/lift-tickets',
    liftieSlug: 'steamboat',
    officialFeed: { kind: 'mtnpowder', id: '6' },
  },
  monarch: {
    officialOpsUrl: 'https://skimonarch.com/conditions/',
    officialPurchaseUrl: 'https://skimonarch.com/tickets/',
    liftieSlug: 'monarch',
    officialFeed: { kind: 'markup', id: 'monarch' },
  },
  telluride: {
    officialOpsUrl: 'https://tellurideskiresort.com/lifts/',
    officialPurchaseUrl: 'https://shop.tellurideskiresort.com/s/passes-and-tickets/winter-lift-tickets/',
    liftieSlug: 'telluride',
    officialFeed: { kind: 'markup', id: 'telluride' },
  },
};

/**
 * The Utah, New Mexico and California batches carry no ops/purchase links of
 * their own here; they get the same two live sources where one exists.
 * Liftie ids are from Liftie's resort directory (github.com/pirxpilot/liftie,
 * `lib/resorts/`, read 2026-10-31). MtnPowder ids were read off the live
 * feed, each one's `Name` matching the mountain.
 */
const REGION_SOURCES: Record<string, ResortSource> = {
  'aspen-mountain': { liftieSlug: 'aspen-mountain', officialFeed: { kind: 'aspen', id: 'AspenMountain' } },
  'aspen-highlands': { liftieSlug: 'aspen-highlands', officialFeed: { kind: 'aspen', id: 'AspenHighlands' } },
  buttermilk: { liftieSlug: 'buttermilk', officialFeed: { kind: 'aspen', id: 'Buttermilk' } },
  snowmass: { liftieSlug: 'snowmass', officialFeed: { kind: 'aspen', id: 'Snowmass' } },
  sunlight: { officialFeed: { kind: 'markup', id: 'sunlight' } },
  powderhorn: { officialFeed: { kind: 'markup', id: 'powderhorn' } },
  'echo-mountain': { officialFeed: { kind: 'markup', id: 'echo' } },
  'granby-ranch': { officialFeed: { kind: 'markup', id: 'granby' } },
  alta: { liftieSlug: 'alta', officialFeed: { kind: 'alta', id: 'alta' } },
  snowbird: { liftieSlug: 'snowbird', officialFeed: { kind: 'powdr', id: 'snowbird' } },
  brighton: { liftieSlug: 'brighton', officialFeed: { kind: 'boyne', id: 'br' } },
  solitude: { liftieSlug: 'solitude', officialFeed: { kind: 'mtnpowder', id: '65' } },
  'park-city': { liftieSlug: 'parkcity', officialFeed: { kind: 'vail', id: 'parkcity' } },
  'deer-valley': { liftieSlug: 'deer-valley', officialFeed: { kind: 'mtnpowder', id: '49' } },
  snowbasin: { liftieSlug: 'snowbasin', officialFeed: { kind: 'markup', id: 'snowbasin' } },
  'brian-head': { liftieSlug: 'brianhead', officialFeed: { kind: 'markup', id: 'brianhead' } },
  'powder-mountain': { officialFeed: { kind: 'markup', id: 'powder-mountain' } },
  'nordic-valley': { officialFeed: { kind: 'markup', id: 'nordic-valley' } },
  sundance: { officialFeed: { kind: 'markup', id: 'sundance' } },
  'beaver-mountain': { officialFeed: { kind: 'markup', id: 'beaver-mountain' } },
  taos: { liftieSlug: 'taos' },
  'angel-fire': { liftieSlug: 'angel-fire', officialFeed: { kind: 'markup', id: 'angel-fire' } },
  'ski-santa-fe': { officialFeed: { kind: 'markup', id: 'santa-fe' } },
  'red-river': { officialFeed: { kind: 'markup', id: 'red-river' } },
  sipapu: { officialFeed: { kind: 'markup', id: 'sipapu' } },
  pajarito: { officialFeed: { kind: 'markup', id: 'pajarito' } },
  'ski-apache': { officialFeed: { kind: 'markup', id: 'ski-apache' } },
  'palisades-tahoe': { liftieSlug: 'palisades', officialFeed: { kind: 'mtnpowder', id: '61' } },
  northstar: { liftieSlug: 'northstar', officialFeed: { kind: 'vail', id: 'northstar' } },
  heavenly: { liftieSlug: 'heavenly', officialFeed: { kind: 'vail', id: 'heavenly' } },
  kirkwood: { liftieSlug: 'kirkwood', officialFeed: { kind: 'vail', id: 'kirkwood' } },
  'sierra-at-tahoe': { liftieSlug: 'sierra', officialFeed: { kind: 'markup', id: 'sierra' } },
  'sugar-bowl': { liftieSlug: 'sugarbowl', officialFeed: { kind: 'markup', id: 'sugarbowl' } },
  boreal: { liftieSlug: 'boreal', officialFeed: { kind: 'powdr', id: 'boreal' } },
  'soda-springs': { officialFeed: { kind: 'powdr', id: 'soda-springs' } },
  'donner-ski-ranch': { liftieSlug: 'donner-ski-ranch', officialFeed: { kind: 'markup', id: 'donner-ski-ranch' } },
  'tahoe-donner': { liftieSlug: 'tahoe-donner', officialFeed: { kind: 'markup', id: 'tahoe-donner' } },
  'dodge-ridge': { officialFeed: { kind: 'markup', id: 'dodge-ridge' } },
  'mt-shasta': { officialFeed: { kind: 'markup', id: 'mt-shasta' } },
  'china-peak': { liftieSlug: 'chinapeak' },
  mammoth: { liftieSlug: 'mammoth-lakes', officialFeed: { kind: 'mtnpowder', id: '60' } },
  'june-mountain': { liftieSlug: 'june-mountain', officialFeed: { kind: 'mtnpowder', id: '59' } },
  'bear-mountain': { officialFeed: { kind: 'mtnpowder', id: '57' } },
  'snow-summit': { officialFeed: { kind: 'mtnpowder', id: '58' } },
  'snow-valley': { liftieSlug: 'snow-valley', officialFeed: { kind: 'mtnpowder', id: '173' } },
  'mountain-high': { liftieSlug: 'mthigh' },
};

export const resortSourceFor = (mountainId: string): ResortSource =>
  RESORT_SOURCES[mountainId] ?? REGION_SOURCES[mountainId] ?? {};
