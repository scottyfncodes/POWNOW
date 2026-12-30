/**
 * The Open-Meteo requests POW NOW makes, defined once for both sides: the
 * proxy's shared weather cache (server/weather.mjs) and the browser's direct
 * fallback (src/providers/live/openMeteoWeather.ts) build the same query, so a
 * payload means the same thing whichever of them fetched it.
 *
 * Three kinds of point, two spans:
 *   forecast  the mid-mountain forecast point: every hourly field the day plan
 *             reads, the daily snowfall aggregate and a week of past weather
 *   point     a base or summit elevation on the mountain itself: temperature
 *             and wind only, which is all that varies with elevation
 *   drive     a place on the road to the mountains: falling snow, gusts and
 *             visibility, for the hours a rider passes it
 *   near      today through five days out: 7 forecast days
 *   far       six to fourteen days out: 16 forecast days, Open-Meteo's limit
 *
 * Open-Meteo answers several comma-separated locations in one request with a
 * list of results in the same order. It still counts each location as at
 * least one call (more past 10 variables or two weeks of data), so batching
 * saves requests and time, not quota; the shared cache is what saves quota.
 */
export const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

export const HOURLY_FIELDS = [
  'temperature_2m',
  'precipitation',
  'snowfall',
  'snow_depth',
  'precipitation_probability',
  'windspeed_10m',
  'windgusts_10m',
  'winddirection_10m',
  'cloudcover',
  'visibility',
  'freezinglevel_height',
];

/** The elevation points only need what varies meaningfully with elevation. */
export const ELEVATION_FIELDS = ['temperature_2m', 'windspeed_10m', 'windgusts_10m'];

/** What the weather does to a drive (src/engine/outlook.ts). */
export const DRIVE_FIELDS = ['snowfall', 'windgusts_10m', 'visibility'];

export const DAILY_FIELDS = ['snowfall_sum'];

/** Days of already-elapsed weather on a forecast point (see openMeteoWeather.ts). */
export const PAST_DAYS = 7;

/** Forecast days fetched for each span. */
export const SPAN_DAYS = { near: 7, far: 16 };

/** The span that covers a date `horizonDays` from today, with a day to spare. */
export function spanFor(horizonDays) {
  return horizonDays + 2 <= SPAN_DAYS.near ? 'near' : 'far';
}

const KINDS = new Set(['forecast', 'point', 'drive']);

/** "39.5022,-106.1497,3170": latitude and longitude at four decimals, elevation in whole metres. */
export function pointKey(point) {
  return `${point.lat.toFixed(4)},${point.lon.toFixed(4)},${Math.round(point.elevationM)}`;
}

/** The inverse of `pointKey`, or null for anything that is not one. */
export function parsePointKey(key) {
  const match = /^(-?\d{1,3}\.\d{4}),(-?\d{1,3}\.\d{4}),(-?\d{1,5})$/.exec(key);
  if (!match) return null;
  return { lat: Number(match[1]), lon: Number(match[2]), elevationM: Number(match[3]) };
}

/** The query string for one request covering `points`, all of one kind and span. */
export function weatherQuery(kind, span, points) {
  if (!KINDS.has(kind)) throw new Error(`Unknown weather kind: ${kind}`);
  const days = SPAN_DAYS[span];
  if (!days) throw new Error(`Unknown weather span: ${span}`);
  const params = new URLSearchParams({
    latitude: points.map((point) => point.lat.toFixed(4)).join(','),
    longitude: points.map((point) => point.lon.toFixed(4)).join(','),
    elevation: points.map((point) => String(Math.round(point.elevationM))).join(','),
  });
  if (kind === 'forecast') {
    params.set('hourly', HOURLY_FIELDS.join(','));
    params.set('daily', DAILY_FIELDS.join(','));
    params.set('past_days', String(PAST_DAYS));
  } else {
    params.set('hourly', (kind === 'drive' ? DRIVE_FIELDS : ELEVATION_FIELDS).join(','));
  }
  params.set('forecast_days', String(days));
  params.set('timezone', 'auto');
  params.set('temperature_unit', 'celsius');
  params.set('windspeed_unit', 'kmh');
  params.set('precipitation_unit', 'mm');
  return params.toString();
}

/**
 * What the snow sorts read from a forecast payload: daily snowfall and hourly
 * snowfall, nothing else. Cut from the same cached forecast the mountain page
 * uses, so a mountain's "next 5 days" is the same number on both screens.
 */
export function outlookOf(payload) {
  return {
    daily: { time: payload?.daily?.time, snowfall_sum: payload?.daily?.snowfall_sum },
    hourly: { time: payload?.hourly?.time, snowfall: payload?.hourly?.snowfall },
  };
}
