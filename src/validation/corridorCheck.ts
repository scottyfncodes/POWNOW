import { OUTLOOK_CONFIG } from '@/config/outlook';
import { CORRIDOR_PROFILES } from '@/data/corridorProfiles';
import { MOUNTAINS } from '@/data/mountains';
import type { CorridorReading } from '@/domain/corridor';
import type { DateKey } from '@/domain/dates';
import type { AccessRoute } from '@/domain/mountain';
import type { RoadStatus } from '@/domain/road';
import { formatClock, HOUR, type MinuteOfDay, type Minutes } from '@/domain/time';
import { trafficDay, type TrafficDayKind } from '@/domain/trafficDay';
import { corridorLeg, READING_FADE_MINUTES, readingFor, readingWeight, stretchOf } from '@/engine/corridor';
import { hourAt, recentSnowIn } from '@/engine/driveWeather';
import { makeContext } from '@/engine/inputs';
import { localClock } from '@/history/recommendationSnapshot';
import { CdotTravelTimesProvider } from '@/providers/live/cdotTravelTimes';
import { CotripRoadProvider, eventMatches, isFullClosure, type RoadEvent, type RoadEventsResponse } from '@/providers/live/cotripRoad';
import { cachedJson } from '@/providers/live/fetchCache';
import { NwsAlertsProvider } from '@/providers/live/nwsAlerts';
import { OpenMeteoWeatherProvider } from '@/providers/live/openMeteoWeather';
import type { ProviderContext } from '@/providers/types';

/**
 * How close POW NOW's highway times come to what CDOT measures (docs/checking-i70.md).
 *
 * Three kinds of number meet here and are never mixed. **Measured** is CDOT's travel time for a stretch, an
 * observation. **Forecast** is what the app would have said earlier for this minute: that hour's measurement fading
 * into the usual pattern (`engine/corridor.ts#withReading`). **Estimate** is the usual pattern alone, which is all a
 * day planned ahead ever has.
 *
 * Measurements live in this process and end with it. What comes out is POW NOW's own error, never CDOT's times:
 * storing those waits on CDOT's terms (docs/historical-record.md). Google is never asked.
 */

/** Trips from Denver whose highway stretch the app shows a rider: between them, every stretch it reads. */
const TRIPS = ['vail', 'copper', 'keystone', 'loveland', 'winter-park', 'echo-mountain'];
const LEGS = ['outbound', 'return'] as const;
type Leg = (typeof LEGS)[number];

/** How far ahead the app's forecast is checked. Past `READING_FADE_MINUTES` it is the pattern, checked as that. */
export const HORIZONS: readonly Minutes[] = [30, 60];
/** Minutes over an empty road that a rider would call a slowdown, for scoring the rush hours alone. */
export const SLOW_MINUTES = 10;
/** Within this, a rider would call the estimate right. */
export const CLOSE_MINUTES = 10;
/** Polls drift. Two measurements this near the horizon are that far apart. */
const SLACK_MINUTES = 5;

/** One stretch at one moment: what CDOT measured beside what the app knew. */
export interface Sample {
  stretch: string;
  leg: Leg;
  /** When CDOT measured it. */
  atMs: number;
  date: DateKey;
  minute: MinuteOfDay;
  measured: Minutes;
  emptyRoad: Minutes;
  pattern: Minutes;
  closed: boolean;
  snow: boolean;
}

/** An incident on the watched highway, reduced to what a count needs. `key` tells two apart and is never printed. */
export interface Incident {
  key: string;
  kind: 'crash' | 'closure' | 'lane closure' | 'express lane open';
  legs: readonly Leg[];
}

/** What surrounded one look at the road. Null means that source did not answer, which is not "nothing happening". */
export interface Conditions {
  minute: MinuteOfDay;
  incidents: Incident[] | null;
  /** Forecast for this hour, the worst of the corridor's weather points: inches over the last 3 hours, and gusts. */
  weather: { snowIn: number; gustMph: number } | null;
  /** Names of the NWS alerts in force along the corridor. */
  alerts: string[] | null;
}

/** C-470 to Vail, the highway the watched stretches cover. */
const WATCHED = { routeName: 'I-70', markers: [176, 260] as [number, number] };

export function incidentsIn(events: readonly RoadEvent[]): Incident[] {
  return events.flatMap((event): Incident[] => {
    if (event.kind !== 'incident' || !eventMatches(event, WATCHED)) return [];
    const type = event.type ?? '';
    const lanes = (event.laneImpacts ?? []).some((impact) => impact.closedLaneTypes?.some((lane) => /\blanes?\b/i.test(lane) && !/shoulder/i.test(lane)));
    const kind = isFullClosure(event) ? 'closure' : /crash/i.test(type) ? 'crash' : /^mexl open/i.test(type) ? 'express lane open' : lanes ? 'lane closure' : null;
    if (!kind) return [];
    const way = event.direction?.toLowerCase() ?? '';
    return [{ key: [type, event.startMarker, event.startTime].join('|'), kind, legs: way.startsWith('w') ? ['outbound'] : way.startsWith('e') ? ['return'] : LEGS }];
  });
}

const routes: { route: AccessRoute; leg: Leg }[] = TRIPS.flatMap((id) => {
  const route = MOUNTAINS.find((mountain) => mountain.id === id)?.accessRoutes.find((candidate) => candidate.originId === 'denver');
  return route ? LEGS.map((leg) => ({ route, leg })) : [];
});

export function sampleOf(reading: CorridorReading, leg: Leg, road: RoadStatus | null, date: DateKey, minute: MinuteOfDay): Sample {
  const { segment, freeFlowMinutes, versusTypicalMinutes } = reading;
  const heading = leg === 'outbound' ? 'w' : 'e';
  return {
    stretch: segment.name,
    leg,
    atMs: Date.parse(segment.updatedAt),
    date,
    minute,
    measured: segment.minutes,
    emptyRoad: freeFlowMinutes,
    pattern: segment.minutes - versusTypicalMinutes,
    closed: road?.closures.some((closure) => !closure.direction || closure.direction.startsWith(heading)) ?? false,
    snow: road !== null && (road.tractionLawInEffect || (road.condition === 'snow-packed' && (road.snowPackedShare ?? 1) >= OUTLOOK_CONFIG.snowPackedShare.elevated)),
  };
}

/** Days nobody expects a ski rush: a scheduled check has nothing to learn on them. */
export const quietDay = (nowMs: number): boolean => ['weekday', 'holiday-quiet'].includes(trafficDay(localClock(nowMs, 'America/Denver').today).kind);

/** One look at the road, through the same proxy and providers the app uses. */
export async function look(apiBaseUrl: string, nowMs: number): Promise<{ samples: Sample[]; roadReport: boolean; conditions: Conditions } | { failed: string }> {
  const { today: date, now: minute } = localClock(nowMs, 'America/Denver');
  const context = makeContext(date, date, minute);
  const times = await new CdotTravelTimesProvider({ apiBaseUrl }).getSegments(context);
  if (times.status !== 'ok') return { failed: times.reason };
  const roads = new CotripRoadProvider({ apiBaseUrl });
  let roadReport = true;
  const seen = new Map<string, Sample>();
  for (const { route, leg } of routes) {
    const drive = corridorLeg(route, leg, CORRIDOR_PROFILES);
    const reading = drive && readingFor(drive, route.corridorId, times.data, { date, now: minute, nowMs, checkedAt: times.provenance.fetchedAt ?? '' });
    if (!drive || !reading || seen.has(reading.segment.id)) continue;
    const status = await roads.getCorridorStatus(route.corridorId, context, stretchOf(drive));
    if (status.status !== 'ok') roadReport = false;
    seen.set(reading.segment.id, sampleOf(reading, leg, status.status === 'ok' ? status.data : null, date, minute));
  }
  return { samples: [...seen.values()], roadReport, conditions: await conditionsAt(apiBaseUrl, context, minute) };
}

/** Each source fails alone: a missing forecast must not cost the morning its measurements. */
async function conditionsAt(apiBaseUrl: string, context: ProviderContext, minute: MinuteOfDay): Promise<Conditions> {
  const points = CORRIDOR_PROFILES.find((profile) => profile.highway === WATCHED.routeName)?.weatherPoints ?? [];
  const nws = new NwsAlertsProvider();
  const [roads, weather, alerts] = await Promise.all([
    // The same request the road report above just made, answered from its cache.
    cachedJson<RoadEventsResponse>(`${apiBaseUrl}/api/road-conditions`, { timeoutMs: 10_000, ttlMs: 5 * 60_000 }).catch(() => null),
    new OpenMeteoWeatherProvider({ apiBaseUrl }).getDriveWeather(points, context).catch(() => null),
    Promise.all(points.map((place) => nws.getAlertsAt(place.point, context).catch(() => null))),
  ]);
  const hours = weather?.status === 'ok' ? Object.values(weather.data).filter((place) => hourAt(place, minute)) : [];
  const heard = alerts.flatMap((answer) => (answer?.status === 'ok' ? [answer.data] : []));
  return {
    minute,
    incidents: roads?.value.events && roads.value.feeds?.incidents !== false ? incidentsIn(roads.value.events) : null,
    weather: hours.length ? { snowIn: Math.max(...hours.map((place) => recentSnowIn(place, minute) ?? 0)), gustMph: Math.max(...hours.map((place) => hourAt(place, minute)!.gustMph)) } : null,
    // A point that did not answer could hold the one alert that matters.
    alerts: heard.length === points.length ? [...new Set(heard.flat().map((alert) => alert.event))].sort() : null,
  };
}

/* ------------------------------------------------------------------ scoring */

export interface ErrorStats {
  checks: number;
  /** Mean size of the miss, minutes. */
  off: number;
  /** Mean signed miss: above zero, the app said longer than it was. */
  bias: number;
  worst: number;
  /** Share within `CLOSE_MINUTES`, 0..1. */
  close: number;
}

export function errorOf(pairs: readonly { said: Minutes; measured: Minutes }[]): ErrorStats | null {
  if (pairs.length === 0) return null;
  const misses = pairs.map(({ said, measured }) => said - measured);
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const sizes = misses.map(Math.abs);
  return { checks: pairs.length, off: mean(sizes), bias: mean(misses), worst: Math.max(...sizes), close: sizes.filter((size) => size <= CLOSE_MINUTES).length / sizes.length };
}

/** What the app would have said `ahead` minutes earlier for each sample, beside the guess "same as now" made then. */
export function forecastsFor(samples: readonly Sample[], ahead: Minutes): { sample: Sample; forecast: Minutes; sameAsThen: Minutes }[] {
  return samples.flatMap((sample) => {
    const then = samples
      .filter((other) => other.stretch === sample.stretch && other.leg === sample.leg)
      .map((other) => ({ other, drift: Math.abs((sample.atMs - other.atMs) / 60_000 - ahead) }))
      .filter(({ drift }) => drift <= SLACK_MINUTES)
      .sort((a, b) => a.drift - b.drift)[0]?.other;
    if (!then) return [];
    const forecast = Math.round(sample.pattern + (then.measured - then.pattern) * readingWeight(ahead));
    return [{ sample, forecast, sameAsThen: then.measured }];
  });
}

export const isSlow = (minutes: Minutes, sample: Sample): boolean => minutes - sample.emptyRoad >= SLOW_MINUTES;

/** Did the usual rush come when the pattern says? Hours are listed because the hour is what a rider plans on. */
export function rushCalls(samples: readonly Sample[]) {
  const calls = samples.map((sample) => ({ sample, expected: isSlow(sample.pattern, sample), was: isSlow(sample.measured, sample) }));
  const hours = (wanted: (call: (typeof calls)[number]) => boolean, leg: Leg): MinuteOfDay[] =>
    [...new Set(calls.filter((call) => call.sample.leg === leg && wanted(call)).map(({ sample }) => Math.floor(sample.minute / HOUR) * HOUR))].sort((a, b) => a - b);
  return {
    hit: calls.filter(({ expected, was }) => expected && was).length,
    missed: calls.filter(({ expected, was }) => !expected && was).length,
    falseAlarm: calls.filter(({ expected, was }) => expected && !was).length,
    quiet: calls.filter(({ expected, was }) => !expected && !was).length,
    missedHours: { outbound: hours(({ expected, was }) => !expected && was, 'outbound'), return: hours(({ expected, was }) => !expected && was, 'return') },
    falseHours: { outbound: hours(({ expected, was }) => expected && !was, 'outbound'), return: hours(({ expected, was }) => expected && !was, 'return') },
  };
}

/* ------------------------------------------------------------------- report */

const one = (value: number) => value.toFixed(1);
const signed = (value: number) => (Math.abs(value) < 0.05 ? '0.0' : `${value > 0 ? '+' : '-'}${one(Math.abs(value))}`);
const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
const statCells = (stats: ErrorStats | null) => (stats ? [`${stats.checks}`, `${one(stats.off)} min`, `${signed(stats.bias)} min`, `${stats.worst} min`, `${Math.round(stats.close * 100)}%`] : ['0', 'no data', '', '', '']);

const DAY_NAMES: Record<TrafficDayKind, string> = {
  weekday: 'an ordinary weekday', friday: 'an ordinary Friday', saturday: 'an ordinary Saturday', sunday: 'an ordinary Sunday', getaway: 'a getaway day',
  holiday: 'a holiday weekend day', 'holiday-midweek': 'a weekday in a holiday period', 'holiday-return': 'a holiday return day', 'holiday-quiet': 'the holiday itself',
};
/** Gusts from here are worth naming beside a slow road. */
const WINDY_MPH = 35;
const WAYS: Record<Leg, string> = { outbound: 'Westbound', return: 'Eastbound' };
const hourOf = (minute: MinuteOfDay) => Math.floor(minute / HOUR) * HOUR;

/** What was reported and forecast around these samples and looks, in a few words. */
function surroundings(leg: Leg, samples: readonly Sample[], looks: readonly Conditions[]): string {
  const incidents = new Map(looks.flatMap((seen) => seen.incidents ?? []).filter((incident) => incident.legs.includes(leg)).map((incident) => [incident.key, incident.kind]));
  const count = (kind: Incident['kind']) => [...incidents.values()].filter((other) => other === kind).length;
  const weather = looks.flatMap((seen) => seen.weather ?? []);
  const snow = Math.max(0, ...weather.map((seen) => seen.snowIn));
  const gust = Math.max(0, ...weather.map((seen) => seen.gustMph));
  const notes = [
    samples.some((sample) => sample.snow) && 'snow or traction law reported',
    ...(['crash', 'closure', 'lane closure'] as const).map((kind) => count(kind) > 0 && `${kind} reported: ${count(kind)}`),
    count('express lane open') > 0 && 'express lane open',
    snow >= 0.1 && `${one(snow)} in of snow forecast`,
    gust >= WINDY_MPH && `gusts to ${Math.round(gust)} mph forecast`,
    looks.every((seen) => seen.incidents === null) && 'incidents unknown',
    weather.length === 0 && 'weather unknown',
  ].filter(Boolean);
  return notes.join(', ') || 'nothing notable';
}

/** Hour by hour and by direction: whether the surge came, how wrong the app was, and what was going on. */
function hourRows(samples: readonly Sample[], conditions: readonly Conditions[]): string[] {
  const ahead = forecastsFor(samples, HORIZONS[0]!);
  return LEGS.flatMap((leg) =>
    [...new Set(samples.filter((sample) => sample.leg === leg).map((sample) => hourOf(sample.minute)))].sort((a, b) => a - b).map((hour) => {
      const inHour = (sample: Sample) => sample.leg === leg && hourOf(sample.minute) === hour;
      const own = samples.filter(inHour);
      const pattern = errorOf(own.map((sample) => ({ said: sample.pattern, measured: sample.measured })))!;
      const forecast = errorOf(ahead.filter(({ sample }) => inHour(sample)).map(({ sample, forecast: said }) => ({ said, measured: sample.measured })));
      const share = (minutesOf: (sample: Sample) => Minutes) => `${own.filter((sample) => isSlow(minutesOf(sample), sample)).length} of ${own.length}`;
      return row([WAYS[leg], formatClock(hour), share((sample) => sample.pattern), share((sample) => sample.measured), `${signed(pattern.bias)} min`, forecast ? `${one(forecast.off)} min` : 'no data', surroundings(leg, own, conditions.filter((seen) => hourOf(seen.minute) === hour))]);
    }),
  );
}

/** Markdown. Aggregates only: a reader learns how wrong POW NOW was, not what CDOT published. */
export function report(samples: readonly Sample[], looks: { tried: number; failed: number; noRoadReport: number }, conditions: readonly Conditions[] = []): string {
  const days = [...new Set(samples.map((sample) => sample.date))].sort();
  const lines = [`# I-70 predictions against CDOT's measured times`, ''];
  if (samples.length === 0) return [...lines, `No measured times in ${looks.tried} looks (${looks.failed} failed). Nothing was checked.`].join('\n');
  const minutes = samples.map((sample) => sample.minute);
  lines.push(
    `${days.join(', ')}, between ${formatClock(Math.min(...minutes))} and ${formatClock(Math.max(...minutes))} Mountain. ${samples.length} measurements of ${new Set(samples.map((sample) => sample.stretch)).size} stretches. ${looks.tried - looks.failed} of ${looks.tried} looks answered${looks.noRoadReport ? `, ${looks.noRoadReport} without a road report` : ''}.`,
    '',
    ...days.map((day) => {
      const { kind, holiday } = trafficDay(day);
      return `${day}: ${DAY_NAMES[kind]}${holiday ? ` (${holiday})` : ''}.`;
    }),
    conditions.length === 0 || conditions.some((seen) => seen.alerts === null)
      ? 'Weather alerts: not known for the whole time.'
      : `Weather alerts along the way: ${[...new Set(conditions.flatMap((seen) => seen.alerts ?? []))].sort().join(', ') || 'none'}.`,
    '',
    'Measured is an observation by CDOT of a highway stretch, never a door to door drive. "Over" above zero means POW NOW said longer than it was.',
    '',
  );

  const header = [row(['What was said', 'Kind', 'Checks', 'Typical miss', 'Over', 'Worst', `Within ${CLOSE_MINUTES} min`]), row(Array(7).fill('---'))];
  const usual = (chosen: readonly Sample[]) => errorOf(chosen.map((sample) => ({ said: sample.pattern, measured: sample.measured })));
  lines.push('## How far off', '', ...header, row(['Usual pattern', 'Estimate', ...statCells(usual(samples))]));
  for (const ahead of HORIZONS) {
    const made = forecastsFor(samples, ahead);
    lines.push(
      row([`POW NOW, ${ahead} min ahead`, 'Forecast', ...statCells(errorOf(made.map(({ sample, forecast }) => ({ said: forecast, measured: sample.measured }))))]),
      row([`"Same as now", ${ahead} min ahead`, 'For comparison', ...statCells(errorOf(made.map(({ sample, sameAsThen }) => ({ said: sameAsThen, measured: sample.measured }))))]),
    );
  }
  lines.push(row(['An empty road', 'For comparison', ...statCells(errorOf(samples.map((sample) => ({ said: sample.emptyRoad, measured: sample.measured }))))]), '', `More than ${READING_FADE_MINUTES} minutes ahead, POW NOW only has the usual pattern.`, '');

  const groups: [string, (sample: Sample) => boolean][] = [
    ['Usual rush hours', (sample) => isSlow(sample.pattern, sample)],
    ['Other hours', (sample) => !isSlow(sample.pattern, sample)],
    ['Snow or a traction law reported', (sample) => sample.snow],
    ['A closure reported on the drive', (sample) => sample.closed],
  ];
  lines.push('## The usual pattern, by what the road was doing', '', row(['When', 'Checks', 'Typical miss', 'Over', 'Worst', `Within ${CLOSE_MINUTES} min`]), row(Array(6).fill('---')));
  for (const [name, inGroup] of groups) lines.push(row([name, ...statCells(usual(samples.filter(inGroup)))]));

  const calls = rushCalls(samples);
  const when = (hours: { outbound: MinuteOfDay[]; return: MinuteOfDay[] }) =>
    [hours.outbound.length ? `westbound around ${hours.outbound.map(formatClock).join(', ')}` : '', hours.return.length ? `eastbound around ${hours.return.map(formatClock).join(', ')}` : ''].filter(Boolean).join('; ') || 'none';
  lines.push(
    '',
    '## Did the rush come when expected',
    '',
    `Slow means ${SLOW_MINUTES} minutes or more over an empty road.`,
    '',
    `- Expected and came: ${calls.hit}`,
    `- Came unexpected: ${calls.missed} (${when(calls.missedHours)})`,
    `- Expected and did not come: ${calls.falseAlarm} (${when(calls.falseHours)})`,
    `- Quiet as expected: ${calls.quiet}`,
    '',
    '## Hour by hour',
    '',
    'Counts are checks that were, or were expected to be, slow. Roads and incidents are as CDOT reported them. Snow and wind are forecasts for the highest points, not measurements. Something happening in the same hour is not proof it was the cause.',
    '',
    row(['Way', 'Hour', 'Surge expected', 'Surge came', 'Usual pattern over', `Miss ${HORIZONS[0]} min ahead`, 'Around it']),
    row(Array(7).fill('---')),
    ...hourRows(samples, conditions),
    '',
    'One day is one day. Change `src/data/corridorProfiles/i70Mountain.ts` only when several of the same kind of day agree.',
  );
  return lines.join('\n');
}
