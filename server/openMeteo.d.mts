export type WeatherKind = 'forecast' | 'point' | 'drive';
export type WeatherSpan = 'near' | 'far';
export interface WeatherPoint {
  lat: number;
  lon: number;
  elevationM: number;
}
export const OPEN_METEO_FORECAST_URL: string;
export const HOURLY_FIELDS: string[];
export const ELEVATION_FIELDS: string[];
export const DRIVE_FIELDS: string[];
export const DAILY_FIELDS: string[];
export const PAST_DAYS: number;
export const SPAN_DAYS: Record<WeatherSpan, number>;
export function spanFor(horizonDays: number): WeatherSpan;
export function pointKey(point: WeatherPoint): string;
export function parsePointKey(key: string): WeatherPoint | null;
export function weatherQuery(kind: WeatherKind, span: WeatherSpan, points: WeatherPoint[]): string;
export function outlookOf(payload: unknown): {
  daily: { time?: string[]; snowfall_sum?: (number | null)[] };
  hourly: { time?: string[]; snowfall?: (number | null)[] };
};
