import type { ControlPoint } from '@/lib/curve';

/**
 * Where each travel outlook starts. These are POW NOW's own judgement calls,
 * kept in one place so they can be argued with; `outlook.test.ts` holds them.
 */
export const OUTLOOK_CONFIG = {
  /** Snow falling at a point on the road in the hour the rider passes, inches. */
  snowPerHourIn: { elevated: 0.3, high: 1 },
  /** Snow that has fallen there over the three hours up to then: what is on the road, not in the air. */
  recentSnowIn: { elevated: 1, high: 3 },
  /** Gusts, mph. 60 is the same "severe" the mountain's own wind risk uses. */
  gustMph: { elevated: 45, high: 60 },
  /**
   * Visibility, miles, counted only in an hour with that much snow falling too, inches. A quarter mile is the National
   * Weather Service's blizzard line. The model puts these passes inside a cloud about one daytime hour in thirteen,
   * and in six of seven of those no snow falls (60 days to December 29, 2026): that is not a whiteout on the road.
   */
  visibilityMiles: { elevated: 1, high: 0.25, snowIn: { elevated: 0.05, high: 0.3 } },
  /** Minutes over an empty road that an agency measures right now. */
  liveDelayMinutes: { elevated: 20, high: 45 },
  /**
   * Minutes over an empty road the usual pattern expects. Twenty minutes is an ordinary ski morning on I-70, already
   * in the drive time, and warning about it daily would empty the word. A pattern alone never says high: nobody has seen the road.
   */
  typicalDelayMinutes: { elevated: 25 },
  /** Share of the drive's reported miles that are snow-packed or worse. One icy section in eighty miles is not the drive. */
  snowPackedShare: { elevated: 0.2 },
  /** Hourly road forecasts further out than this are not evidence about one hour's drive. */
  forecastDays: 5,
  /** The longest stretch of the drive with no forecast point on it that still counts as covered, minutes. */
  forecastGapMinutes: 120,
  /** A road report no newer than this cannot make a drive favorable by itself, hours. */
  reportMaxAgeHours: 6,
} as const;

/**
 * How long a road report speaks for: fully for the next hour, then less and
 * less, and nothing after three. Past that the forecast speaks instead.
 */
export const ROAD_REPORT = { fullMinutes: 60, goneMinutes: 180 } as const;

/**
 * How much of a route's storm penalty snow on the road costs, by inches in
 * the last three hours: the same scale as `ROAD_DELAY_FACTOR` (0.35 wet, 1
 * snow-packed, 1.7 chain law).
 */
export const SNOW_ROAD_FACTOR: ControlPoint[] = [
  { minute: 0, value: 0 },
  { minute: 0.2, value: 0.35 },
  { minute: 1, value: 1 },
  { minute: 3, value: 1.7 },
];
