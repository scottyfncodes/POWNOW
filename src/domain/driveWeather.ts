import type { MinuteOfDay } from './time';

/** One hour of forecast on the road, `from` being the minute the hour starts. */
export interface DriveHour {
  from: MinuteOfDay;
  snowfallIn: number;
  gustMph: number;
  visibilityMiles: number;
}

/** The forecast for one day at each place asked about, by point id. A place with no forecast is absent. */
export type DriveWeather = Record<string, DriveHour[]>;
