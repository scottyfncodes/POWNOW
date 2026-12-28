/**
 * A typed starting point → coordinates. Street addresses go to the US Census
 * geocoder, towns and ZIPs to Open-Meteo's (GeoNames). Both are free, need no
 * key and get the text and nothing else. Nothing here is cached or logged: a
 * home address is the rider's business.
 */
const CENSUS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const TOWNS_URL = 'https://geocoding-api.open-meteo.com/v1/search';

export const PLACE_QUERY_MAX = 140;
const MAX_PLACES = 5;
/** One town this many times the size of every namesake is the one meant: Denver, not Denver, Pennsylvania. */
const UNMISTAKABLE = 50;

const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
const codeFor = (state) => Object.keys(STATES).find((code) => STATES[code] === state) ?? state;

/** "Bishop, CA", "salt lake city utah" → the town, and the state it named (or null). */
export function splitTown(query) {
  const lower = query.toLowerCase();
  // Longest name first, so "West Virginia" is not a town called West in Virginia.
  const spellings = Object.entries(STATES).flatMap(([code, name]) => [[code, code], [name, code]]).sort((a, b) => b[0].length - a[0].length);
  for (const [spelling, code] of spellings) {
    if (!lower.endsWith(spelling.toLowerCase())) continue;
    const before = query.slice(0, -spelling.length);
    const town = before.replace(/[\s,]+$/, '');
    if (town && town !== before) return { town, state: STATES[code] };
  }
  return { town: query, state: null };
}

const DIRECTIONS = /^(n|s|e|w|ne|nw|se|sw)$/i;
/** The Census answers in capitals: "1600 W 38TH AVE" → "1600 W 38th Ave". */
const titleCase = (text) =>
  text
    .split(/\s+/)
    .map((word) => (DIRECTIONS.test(word) ? word.toUpperCase() : word.toLowerCase().replace(/^[a-z]/, (letter) => letter.toUpperCase())))
    .join(' ');

const isPoint = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/** The Census geocoder's matches, as places. */
export function placesFromCensus(payload) {
  return (payload?.result?.addressMatches ?? [])
    .filter((match) => isPoint(match?.coordinates?.y, match?.coordinates?.x) && match.addressComponents?.city)
    .slice(0, MAX_PLACES)
    .map(({ matchedAddress, coordinates, addressComponents: { city, state, zip } }) => {
      const town = titleCase(city);
      return {
        name: town,
        label: `${titleCase(String(matchedAddress).split(',')[0])}, ${town}, ${state} ${zip}`,
        lat: coordinates.y,
        lon: coordinates.x,
        exact: true,
      };
    });
}

/**
 * The town search's matches, as places: towns only (it also knows peaks and
 * airports), the name as typed where there is one, those in the mountain West
 * first, then by size.
 */
export function placesFromTowns(payload, { town, state }, isWest) {
  const towns = (payload?.results ?? []).filter(
    (r) => /^PPL/.test(r?.feature_code ?? '') && isPoint(r.latitude, r.longitude) && r.admin1 && (!state || r.admin1 === state),
  );
  const same = towns.filter((r) => r.name.toLowerCase() === town.toLowerCase());
  const named = same.length > 0 ? same : towns;
  const sized = named.some((r) => r.population > 0) ? named.filter((r) => r.population > 0) : named;
  const west = (r) => Number(isWest({ lat: r.latitude, lon: r.longitude }));
  const ranked = sized
    .filter((r, i) => sized.findIndex((other) => other.name === r.name && other.admin1 === r.admin1) === i)
    .sort((a, b) => west(b) - west(a) || (b.population ?? 0) - (a.population ?? 0));
  const [first, ...rest] = ranked;
  const sure = first && west(first) && rest.every((r) => (first.population ?? 0) >= UNMISTAKABLE * (r.population ?? 0));
  return (sure ? [first] : ranked.slice(0, MAX_PLACES)).map((r) => ({
    name: r.name,
    label: `${r.name}, ${codeFor(r.admin1)}`,
    lat: r.latitude,
    lon: r.longitude,
    exact: false,
  }));
}

/** Up to five places for what was typed; an empty list when nothing matched. */
export async function findPlaces(query, { fetchJson, isWest }) {
  // "1600 Broadway, Denver": a house number, then a word.
  if (/^\d+\S*\s+\S*[a-z]/i.test(query)) {
    const params = new URLSearchParams({ address: query, benchmark: 'Public_AR_Current', format: 'json' });
    return placesFromCensus(await fetchJson(`${CENSUS_URL}?${params}`));
  }
  const search = async (name, wanted) => {
    const params = new URLSearchParams({ name, count: '20', language: 'en', countryCode: 'US' });
    return placesFromTowns(await fetchJson(`${TOWNS_URL}?${params}`), wanted, isWest);
  };
  const zip = /(?:^|\s)(\d{5})(?:-\d{4})?$/.exec(query)?.[1];
  if (zip) {
    const [place] = await search(zip, { town: '', state: null });
    return place ? [{ ...place, label: `${place.label} ${zip}` }] : [];
  }
  const wanted = splitTown(query);
  const places = await search(wanted.town, wanted);
  // "Fort Washington" is a town, not a fort in Washington.
  return places.length > 0 || !wanted.state ? places : search(query, { town: query, state: null });
}
