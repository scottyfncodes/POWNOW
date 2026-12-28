/**
 * Where every number in live mode comes from — the credits on the home
 * screen. Kept here, next to the other reference data, so it changes when a
 * provider changes. `live: false` marks researched reference data that is
 * written into the app, not fetched.
 */
export interface DataSourceCredit {
  /** What it supplies, in the rider's words. */
  what: string;
  /** Who publishes it. */
  who: string;
  /** Omitted when the source is many sites, each linked where it's used. */
  url?: string;
  live: boolean;
  /** The licence the data is published under, and what this app changed, when the licence asks for both. */
  licence?: { name: string; url: string; changes: string };
}

export const DATA_SOURCES: DataSourceCredit[] = [
  {
    what: 'Weather & snowfall',
    who: 'Open-Meteo',
    url: 'https://open-meteo.com',
    live: true,
    // CC BY 4.0 asks for the licence and an indication of changes alongside the credit.
    licence: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', changes: 'converted to US units and summarized' },
  },
  { what: 'Measured snowpack', who: 'USDA NRCS SNOTEL', url: 'https://wcc.sc.egov.usda.gov', live: true },
  { what: 'Weather alerts', who: 'National Weather Service', url: 'https://www.weather.gov', live: true },
  { what: 'Lifts & runs open', who: "the resort's own board or snow report, where one exists", live: true },
  { what: 'Lift status, elsewhere', who: 'Liftie (community, unofficial)', url: 'https://liftie.info', live: true },
  { what: 'Drive times & traffic', who: 'Google Maps Routes', url: 'https://developers.google.com/maps/documentation/routes', live: true },
  { what: 'Road conditions & closures', who: 'CDOT COtrip', url: 'https://www.cotrip.org', live: true },
  { what: 'Address lookup', who: 'US Census Bureau', url: 'https://geocoding.geo.census.gov/geocoder/', live: true },
  {
    what: 'Town & ZIP lookup',
    who: 'Open-Meteo, from GeoNames',
    url: 'https://www.geonames.org',
    live: true,
    licence: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', changes: 'filtered to US towns' },
  },
  { what: 'Map', who: 'Esri & Leaflet', url: 'https://leafletjs.com', live: true },
  // Linked per mountain, on its own page — there's no one site to credit.
  { what: 'Tickets, parking, trail maps & dining', who: "each resort's own site, linked on every mountain", live: false },
];
