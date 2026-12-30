import { SNOW_ROAD_FACTOR } from '@/config/outlook';
import type { HourlyWeather } from '@/domain/conditions';
import type { DriveHour } from '@/domain/driveWeather';
import { HOUR, type MinuteOfDay, type Minutes } from '@/domain/time';
import { sampleCurve } from '@/lib/curve';
import type { DriveStop } from './corridor';

/** Snow this recent is still on the road, or the plows are still at it. */
const ROAD_MEMORY_HOURS = 3;

/** When a rider who leaves at `departure` reaches a point that far along the drive. */
export const passingAt = (departure: MinuteOfDay, driveMinutes: Minutes, stop: DriveStop): MinuteOfDay => departure + driveMinutes * stop.share;

export const hourAt = (hours: readonly DriveHour[] | undefined, minute: MinuteOfDay): DriveHour | null =>
  hours?.find((hour) => minute >= hour.from && minute < hour.from + HOUR) ?? null;

/** Inches fallen in the hours up to and including the one the rider passes in; null with no forecast for that hour. */
export function recentSnowIn(hours: readonly DriveHour[] | undefined, minute: MinuteOfDay): number | null {
  const now = hourAt(hours, minute);
  if (!now || !hours) return null;
  return hours.filter((hour) => hour.from <= now.from && hour.from > now.from - ROAD_MEMORY_HOURS * HOUR).reduce((sum, hour) => sum + hour.snowfallIn, 0);
}

/** A share of the storm penalty, 0 to 1.7, from the snow expected at each point as the rider passes it. Null with no forecast. */
export function roadFactorAt(
  stops: readonly DriveStop[],
  weather: Readonly<Record<string, readonly DriveHour[]>>,
  departure: MinuteOfDay,
  driveMinutes: Minutes,
): number | null {
  const factors = stops.flatMap((stop) => {
    const snow = recentSnowIn(weather[stop.id], passingAt(departure, driveMinutes, stop));
    return snow === null ? [] : [sampleCurve(SNOW_ROAD_FACTOR, snow)];
  });
  return factors.length === 0 ? null : factors.reduce((sum, factor) => sum + factor, 0) / factors.length;
}

/** The mountain's own forecast, read as the far end of the drive: snow only, since its wind is the ridge's and not the road's. */
export const AT_MOUNTAIN = 'mountain';
export const mountainHours = (hourly: readonly HourlyWeather[]): DriveHour[] =>
  // These rows are stamped at the end of the hour they cover (see `getDriveWeather`).
  hourly.map((hour) => ({ from: hour.minute - HOUR, snowfallIn: hour.snowfallIn, gustMph: 0, visibilityMiles: 10 }));
