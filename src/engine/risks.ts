import type { WeatherAlert } from '@/domain/alerts';
import { type DayRisk, sortRisks } from '@/domain/risk';
import type { MinuteOfDay } from '@/domain/time';
import type { TravelOutlook } from '@/domain/outlook';
import type { DayInputs } from './inputs';
import { travelRisk } from './outlook';
import { weatherAt } from './snowClock';

/**
 * What could ruin the day, read from the same inputs the score uses.
 *
 * Every risk here needs real evidence in the inputs: a forecast number, a
 * lift report, an NWS product or a road report. A feed that is down produces
 * no risk at all (the plan's confidence and caveats already say the feed is
 * down); it never produces an imagined one.
 */

/*
 * Wind. The summit tiers match `scoring.ts` (25 / 45 mph sustained), so the
 * factor note and the warning always agree on what "severe" means. Gusts are
 * read across the hours you are actually on the hill, because a 70 mph gust
 * at 3 AM closes nothing.
 */
export const SEVERE_PEAK_WIND_MPH = 45;
const STRONG_PEAK_WIND_MPH = 35;
export const SEVERE_GUST_MPH = 60;
const STRONG_GUST_MPH = 45;

/** A real lift report with this share of lifts on hold is a serious problem, not a quirk. */
const SERIOUS_HOLD_SHARE = 0.25;

/** Upper mountain opening this late (avalanche control, wind) costs the best part of a powder morning. */
const LONG_UPPER_DELAY_MINUTES = 60;

/** NWS wind chill at or below this at the summit, on exposed skin, is frostbite in under 30 minutes. */
const DANGEROUS_WIND_CHILL_F = -25;

/** Warnings that mean the mountain itself is compromised (lifts, visibility, exposure). */
const SERIOUS_ALERT_EVENTS = /blizzard warning|high wind warning|extreme cold warning|wind chill warning|avalanche warning|ice storm warning/i;

export function assessRisks(inputs: DayInputs, window: [MinuteOfDay, MinuteOfDay], outlook: TravelOutlook | null = null): DayRisk[] {
  const risks: DayRisk[] = [];
  const travel = outlook && travelRisk(outlook);
  if (travel) risks.push(travel);
  const wind = windRisk(inputs, window);
  if (wind) risks.push(wind);
  const holds = windHoldRisk(inputs);
  if (holds) risks.push(holds);
  risks.push(...alertRisks(inputs.alerts.status === 'ok' ? inputs.alerts.data : []));
  const roads = roadRisk(inputs);
  if (roads) risks.push(roads);
  const delay = upperDelayRisk(inputs);
  if (delay) risks.push(delay);
  const cold = coldRisk(inputs);
  if (cold) risks.push(cold);
  return sortRisks(dedupeWind(risks));
}

function windRisk(inputs: DayInputs, [start, end]: [MinuteOfDay, MinuteOfDay]): DayRisk | null {
  if (inputs.weather.status !== 'ok') return null;
  const weather = inputs.weather.data;
  let windowGust = 0;
  for (let minute = start; minute <= Math.max(start, end); minute += 30) {
    const hour = weatherAt(weather.hourly, minute);
    if (hour) windowGust = Math.max(windowGust, hour.windGustMph);
  }
  const peakWind = weather.peak?.windMph ?? 0;
  const gust = Math.round(Math.max(windowGust, weather.peak?.windGustMph ?? 0));
  const sustained = Math.round(peakWind);

  if (peakWind >= SEVERE_PEAK_WIND_MPH || windowGust >= SEVERE_GUST_MPH) {
    return {
      key: 'wind',
      severity: 'serious',
      title: 'Severe wind up top',
      detail: `Summit wind ${sustained} mph, gusts to ${gust}. Expect upper lifts on hold.`,
      source: 'forecast',
    };
  }
  if (peakWind >= STRONG_PEAK_WIND_MPH || windowGust >= STRONG_GUST_MPH) {
    return {
      key: 'wind',
      severity: 'caution',
      title: 'Strong wind up top',
      detail: `Summit wind ${sustained} mph, gusts to ${gust}. Some upper lifts may hold.`,
      source: 'forecast',
    };
  }
  return null;
}

/** Only a lift report that counts holds can say lifts are on hold; a probability model cannot. */
function windHoldRisk(inputs: DayInputs): DayRisk | null {
  if (!inputs.isToday || inputs.operations.status !== 'ok') return null;
  const ops = inputs.operations.data;
  const held = ops.liftsHold ?? 0;
  if (held <= 0 || ops.liftsTotal <= 0) return null;
  const share = held / ops.liftsTotal;
  return {
    key: 'wind-holds',
    severity: share >= SERIOUS_HOLD_SHARE ? 'serious' : 'caution',
    title: held === 1 ? 'A lift is on hold' : `${held} lifts on hold`,
    detail: `${held} of ${ops.liftsTotal} lifts on hold in this morning's lift report.`,
    source: 'lift report',
  };
}

function alertRisks(alerts: WeatherAlert[]): DayRisk[] {
  return alerts
    .filter((alert) => alert.severity === 'extreme' || /warning/i.test(alert.event))
    .map((alert) => ({
      key: 'alert' as const,
      severity: alert.severity === 'extreme' || SERIOUS_ALERT_EVENTS.test(alert.event) ? ('serious' as const) : ('caution' as const),
      title: alert.event,
      detail: alert.headline,
      source: 'NWS' as const,
    }));
}

function roadRisk(inputs: DayInputs): DayRisk | null {
  const road = inputs.primaryRoadStatus?.status === 'ok' ? inputs.primaryRoadStatus.data : null;
  if (!road) return null;
  // Shut one way or both, with or without a way around: the outlook names the road and the direction.
  if (inputs.drive && [inputs.drive.closed, inputs.drive.detour].some(({ outbound, return: home }) => outbound || home)) return null;
  if (road.tractionLawInEffect || road.condition === 'chains-required') {
    return {
      key: 'roads',
      severity: 'caution',
      title: road.condition === 'chains-required' ? 'Chain law on the drive' : 'Traction law on the drive',
      // The agency's own words where it publishes them (Caltrans states the exact requirement).
      detail: road.summary
        ? `${road.agency ?? 'Road report'}: ${road.summary.replace(/\.$/, '')}.`
        : road.condition === 'chains-required'
          ? 'Chains required on the way up. Expect slow going.'
          : 'Snow tires, 4WD or chains required on the way up.',
      source: 'road report',
    };
  }
  if (road.closures.length > 0) {
    return {
      key: 'roads',
      severity: 'caution',
      title: road.closures.length === 1 ? 'A closure on the drive' : `${road.closures.length} closures on the drive`,
      detail: 'Part of the route is closed. The drive time already allows for it, but check before you leave.',
      source: 'road report',
    };
  }
  return null;
}

function upperDelayRisk(inputs: DayInputs): DayRisk | null {
  if (!inputs.isToday || inputs.operations.status !== 'ok') return null;
  // Some upper lifts always open later than the base; only the delay beyond that is news.
  const delay = inputs.operations.data.upperMountainDelayMinutes - inputs.mountain.operations.upperMountainOpenOffset;
  if (delay < LONG_UPPER_DELAY_MINUTES) return null;
  const hours = Math.floor(delay / 60);
  const minutes = delay % 60;
  const late = minutes === 0 ? `${hours}h` : `${hours}h${String(minutes).padStart(2, '0')}`;
  return {
    key: 'upper-delay',
    severity: 'caution',
    title: 'Upper mountain opens late',
    detail: `Upper lifts expected about ${late} past scheduled opening.`,
    source: 'lift report',
  };
}

function coldRisk(inputs: DayInputs): DayRisk | null {
  if (inputs.weather.status !== 'ok') return null;
  const peak = inputs.weather.data.peak;
  if (!peak) return null;
  const chill = windChillF(peak.temperatureF, peak.windMph);
  if (chill > DANGEROUS_WIND_CHILL_F) return null;
  return {
    key: 'cold',
    severity: 'caution',
    title: 'Dangerous cold up top',
    detail: `Wind chill near ${Math.round(chill)}°F at the summit. Cover every inch of skin.`,
    source: 'forecast',
  };
}

/** The NWS wind chill formula, valid at or below 50°F with wind of 3 mph or more. */
export function windChillF(temperatureF: number, windMph: number): number {
  if (temperatureF > 50 || windMph < 3) return temperatureF;
  const v = windMph ** 0.16;
  return 35.74 + 0.6215 * temperatureF - 35.75 * v + 0.4275 * temperatureF * v;
}

/** An NWS High Wind Warning and the forecast's own wind risk say the same thing: keep the official one. */
function dedupeWind(risks: DayRisk[]): DayRisk[] {
  const officialWind = risks.some((risk) => risk.key === 'alert' && /high wind|blizzard/i.test(risk.title));
  return officialWind ? risks.filter((risk) => risk.key !== 'wind') : risks;
}
