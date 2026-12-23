import type { HourlyWeather, SnowHistory } from '@/domain/conditions';
import type { DateKey } from '@/domain/dates';
import type { Mountain } from '@/domain/mountain';
import type { SkiDayPlan } from '@/domain/plan';
import { at, type MinuteOfDay } from '@/domain/time';
import { bell } from '@/lib/curve';
import { sunPosition } from './sun';
import type { SceneMountain, SceneSky } from './types';

export interface SceneWeather {
  hourly: readonly HourlyWeather[] | null;
  /** Snow on the ground, inches; null when nobody reports it. */
  depthIn: number | null;
  freshIn: number | null;
  /** Summit wind, mph; null falls back to the hour's own. */
  summitWindMph: number | null;
}

export interface SceneMoment {
  sky: SceneSky;
  /** Whether chairs turn at this minute. */
  liftsTurning: boolean;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const step = (v: number, size: number) => Math.round(v / size) * size;

/** Snow on the ground by month, only for a mountain no source reports a depth for. */
const COVERAGE_BY_MONTH = [1, 1, 1, 0.9, 0.5, 0.15, 0, 0, 0.03, 0.15, 0.55, 0.9];

const hourAt = (hourly: readonly HourlyWeather[] | null, minute: MinuteOfDay): HourlyWeather | null => {
  if (!hourly || hourly.length === 0) return null;
  return hourly.reduce((best, hour) => (Math.abs(hour.minute + 30 - minute) < Math.abs(best.minute + 30 - minute) ? hour : best));
};

export const sceneMountain = (mountain: Mountain): SceneMountain => ({
  id: mountain.id,
  alpine: mountain.terrain.aboveTreelineShare,
  verticalFt: mountain.elevations.verticalFt,
  acres: mountain.terrain.acres,
});

/**
 * The light and weather over a mountain at one minute: the sun where it
 * really is, the forecast's own cloud, visibility, snowfall and wind, and as
 * much white on the ground as is reported. With no forecast the sky is a
 * plain, dry one; the picture never shows a storm nobody forecast.
 *
 * Values are stepped, so the picture is redrawn when the light has visibly
 * moved and not every minute.
 */
export function sceneMoment(mountain: Mountain, date: DateKey, minute: MinuteOfDay, weather: SceneWeather): SceneMoment {
  const shown = step(minute, 10);
  const sun = sunPosition(mountain.coordinates, mountain.state, date, shown);
  const hour = hourAt(weather.hourly, shown);
  const month = Number(date.slice(5, 7)) - 1;

  const visibility = hour ? clamp01(hour.visibility) : 1;
  // Without a cloud figure, how far the sun on the snow falls short of a clear hour's stands in for one, by day only.
  const clearSun = hour ? 0.32 + 0.9 * bell(hour.minute, at(13, 30), 260) : 1;
  const reported = hour?.cloudCoverPct != null ? hour.cloudCoverPct / 100 : hour && sun.altitude > 5 ? 1 - hour.sunFactor / clearSun : null;
  const cloud = Math.max(reported ?? 0.2, hour && hour.snowfallIn > 0.02 ? 0.85 : 0, visibility < 0.7 ? 1 - visibility : 0);
  const depth = weather.depthIn;
  const coverage = depth != null ? (depth <= 0.5 ? 0.04 : clamp01(0.3 + depth / 28)) : (COVERAGE_BY_MONTH[month] ?? 1);

  return {
    sky: {
      sunAltitude: step(sun.altitude, 1),
      sunAzimuth: step(sun.azimuth, 3),
      cloud: step(clamp01(cloud), 0.1),
      visibility: step(visibility, 0.1),
      snowfall: hour ? step(hour.snowfallIn, 0.05) : 0,
      wind: step(weather.summitWindMph ?? hour?.windMph ?? 0, 5),
      coverage: step(coverage, 0.05),
      fresh: step(clamp01(0.12 + (weather.freshIn ?? 0) / 9), 0.1),
    },
    liftsTurning: shown >= mountain.operations.weekdayOpen && shown <= mountain.operations.lastChair,
  };
}

/**
 * The same, for a mountain known only by its snow outlook (no hourly series,
 * no depth): it snows in the picture when the model has it snowing this hour.
 */
export function outlookMoment(mountain: Mountain, date: DateKey, minute: MinuteOfDay, history: SnowHistory | null): SceneMoment {
  const recent = history?.recent ?? null;
  const moment = sceneMoment(mountain, date, minute, { hourly: null, depthIn: null, freshIn: recent?.last24hIn ?? null, summitWindMph: null });
  const falling = recent?.nowInPerHour ?? 0;
  if (falling < 0.03) return moment;
  return { ...moment, sky: { ...moment.sky, snowfall: step(falling, 0.05), cloud: 0.9, visibility: step(Math.max(0.3, 0.8 - falling * 0.3), 0.1) } };
}

/** The minute a plan's picture is of: now, or for a day ahead the start of its best window. */
export const planMinute = (plan: SkiDayPlan, now: MinuteOfDay | null): MinuteOfDay =>
  plan.isToday && now != null ? now : (plan.snowClock.prime?.start ?? plan.snowClock.open) + 30;

export function planMoment(plan: SkiDayPlan, now: MinuteOfDay | null): SceneMoment {
  const moment = sceneMoment(plan.mountain, plan.date, planMinute(plan, now), {
    hourly: plan.hourlyWeather,
    depthIn: plan.snowpack?.snowDepthIn ?? plan.modelSnowDepthIn,
    freshIn: plan.freshSnowIn,
    summitWindMph: plan.peakConditions?.windMph ?? null,
  });
  return { ...moment, liftsTurning: moment.liftsTurning && plan.offSeasonMessage === null };
}
