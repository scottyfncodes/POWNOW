import { OUTLOOK_CONFIG } from '@/config/outlook';
import type { WeatherAlert } from '@/domain/alerts';
import type { DepartureOption, ReturnOption } from '@/domain/plan';
import type { DayRisk } from '@/domain/risk';
import { describeRoadReport } from '@/domain/road';
import { type DriveDirection, type LegOutlook, type OutlookSignal, type OutlookState, outlookTitle, type TravelOutlook } from '@/domain/outlook';
import { formatClock, formatDuration, HOUR, type MinuteOfDay, type Minutes } from '@/domain/time';
import { delaysAlong, type DriveStop, READING_FADE_MINUTES, READING_MAX_AGE_MINUTES } from './corridor';
import { AT_MOUNTAIN, hourAt, passingAt, recentSnowIn } from './driveWeather';
import { type DayInputs, reportWeight } from './inputs';
import { travelAt } from './travel';

/**
 * How the drive looks each way, at the times this plan makes it.
 *
 * Each thing known about a direction becomes one signal that names what it
 * rests on. The worst signal decides. With none to worry about, the drive is
 * `favorable` only when there is current or forecast evidence about the road
 * itself; a usual traffic pattern is never enough, and a feed that is down
 * makes the answer `unknown`. Nothing here is a claim that a road is safe.
 *
 * The score reads it once: weather, warnings, reports and closures on each leg
 * are the `roads` factor. Slow traffic is not, because `travel` and `traffic`
 * already charge for it. `high` and `avoid` also cap the day, through `risks.ts`.
 */

const SEVERITY: Record<OutlookState, number> = { favorable: 0, unknown: 1, elevated: 2, high: 3, avoid: 4 };
/** Of two signals that are equally bad, the one somebody has seen comes first. */
const KIND_ORDER: Record<OutlookSignal['kind'], number> = { live: 0, forecast: 1, typical: 2, unavailable: 3 };

export interface DriveTime {
  departure: MinuteOfDay;
  driveMinutes: Minutes;
}

export function travelOutlook(
  inputs: DayInputs,
  departure: Pick<DepartureOption, 'departure' | 'driveMinutes'> | null,
  ret: Pick<ReturnOption, 'departure' | 'driveMinutes'> | null,
): TravelOutlook {
  const outbound = legOutlook(inputs, 'outbound', departure);
  const back = legOutlook(inputs, 'return', ret);
  const difference = SEVERITY[outbound.state] - SEVERITY[back.state];
  const worse = difference > 0 ? outbound : difference < 0 ? back : KIND_ORDER[outbound.because.kind] <= KIND_ORDER[back.because.kind] ? outbound : back;
  const because =
    outbound.because.about === 'closure' && back.because.about === 'closure' && difference === 0
      ? { ...worse.because, text: worse.because.text.replace('on the way up', 'both ways') }
      : worse.because;
  return { state: worse.state, governs: difference === 0 ? 'both' : worse.direction, because, outbound, return: back };
}

/** The optimizer pairs every drive up with every drive home, so each leg is worked out once per set of inputs. */
const legCache = new WeakMap<DayInputs, Map<string, LegOutlook>>();

export function legOutlook(inputs: DayInputs, direction: DriveDirection, drive: DriveTime | null): LegOutlook {
  let legs = legCache.get(inputs);
  if (!legs) legCache.set(inputs, (legs = new Map()));
  const key = `${direction}:${drive?.departure}:${drive?.driveMinutes}`;
  let leg = legs.get(key);
  if (!leg) legs.set(key, (leg = readLeg(inputs, direction, drive)));
  return leg;
}

function readLeg(inputs: DayInputs, direction: DriveDirection, drive: DriveTime | null): LegOutlook {
  const closure = closureSignal(inputs, direction, drive);
  const signals = [
    closure,
    ...(drive ? [...alertSignals(inputs, direction, drive), roadSignal(inputs, drive), weatherSignal(inputs, direction, drive)] : []),
    // Closed is why there is no drive time; saying both says it twice.
    closure && !drive ? null : trafficSignal(inputs, direction, drive),
  ].filter((signal): signal is OutlookSignal => signal !== null);

  const ranked = [...signals].sort(
    (a, b) => SEVERITY[b.state ?? 'favorable'] - SEVERITY[a.state ?? 'favorable'] || Number(a.state === null) - Number(b.state === null) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind],
  );
  const worst = ranked[0];
  if (worst?.state && worst.state !== 'favorable') return { direction, state: worst.state, because: worst, signals: ranked };

  // Nothing to worry about in what was read. Was enough read?
  const seen = ranked.find((signal) => signal.state === 'favorable' && (signal.about === 'weather' || signal.about === 'roads'));
  const timed = signals.some((signal) => signal.about === 'traffic' && signal.kind !== 'unavailable');
  if (seen && timed) return { direction, state: 'favorable', because: seen, signals: [seen, ...ranked.filter((signal) => signal !== seen)] };
  const missing =
    (timed ? signals.find((signal) => signal.about === 'weather' && signal.state === null) : signals.find((signal) => signal.about === 'traffic')) ??
    unavailableSignal('weather', 'No forecast or road report for this drive right now.');
  return { direction, state: 'unknown', because: missing, signals: [missing, ...ranked.filter((signal) => signal !== missing)] };
}

const unavailableSignal = (about: OutlookSignal['about'], text: string, source = ''): OutlookSignal => ({ about, state: null, kind: 'unavailable', source, asOf: null, text });

const minutesAhead = (inputs: DayInputs, minute: MinuteOfDay): Minutes => (inputs.now === undefined ? 0 : minute - inputs.now);

/* ----------------------------------------------------------------- closures */

function closureSignal(inputs: DayInputs, direction: DriveDirection, drive: DriveTime | null): OutlookSignal | null {
  const detour = inputs.drive?.detour[direction];
  const road = inputs.drive?.closed[direction] ?? detour;
  if (!road || inputs.primaryRoadStatus?.status !== 'ok') return null;
  const { agency = 'The road agency' } = inputs.primaryRoadStatus.data;
  const { fetchedAt } = inputs.primaryRoadStatus.provenance;
  if (detour) {
    return {
      about: 'closure',
      state: 'elevated',
      kind: 'live',
      source: agency,
      asOf: fetchedAt ?? null,
      text: `${agency} reports ${road} closed ${direction === 'outbound' ? 'on the way up' : 'on the way home'}. The drive time takes the longer way around.`,
    };
  }
  // A closure is a fact about now. Hours from now it is a warning.
  const later = drive !== null && direction === 'return' && reportWeight(minutesAhead(inputs, drive.departure)) === 0;
  return {
    about: 'closure',
    state: later ? 'high' : 'avoid',
    kind: 'live',
    source: agency,
    asOf: fetchedAt ?? null,
    text: later
      ? `${agency} reports ${road} closed on the way home right now. It may or may not reopen by ${formatClock(drive.departure)}.`
      : `${agency} reports ${road} closed ${direction === 'outbound' ? 'on the way up' : 'on the way home'}.`,
  };
}

/* ----------------------------------------------------------------- warnings */

/** Warnings about the road's weather. An avalanche warning is about the backcountry, and says so. */
const SEVERE_WARNING = /blizzard warning|ice storm warning|high wind warning|snow squall warning/i;
const WINTER_NOTICE = /winter storm warning|winter weather advisory/i;

function alertSignals(inputs: DayInputs, direction: DriveDirection, drive: DriveTime): OutlookSignal[] {
  const fetchedAt = inputs.alerts.status === 'ok' ? (inputs.alerts.provenance.fetchedAt ?? null) : null;
  const seen = new Set<string>();
  return stopsOf(inputs, direction).flatMap((stop) => {
    const alerts = stop.id === AT_MOUNTAIN ? (inputs.alerts.status === 'ok' ? inputs.alerts.data : []) : (inputs.drive?.alerts[stop.id] ?? []);
    const passing = passingAt(drive.departure, drive.driveMinutes, stop);
    return alerts.flatMap((alert): OutlookSignal[] => {
      const state = alertState(alert);
      if (!state || seen.has(alert.id) || !inForceAt(alert, inputs.date, passing)) return [];
      seen.add(alert.id);
      return [{
        about: 'alert',
        state,
        // Issued now, about hours or days from now.
        kind: inputs.isToday ? 'live' : 'forecast',
        source: 'NWS',
        asOf: fetchedAt,
        text: alert.travel ? `${alert.event} at ${stop.name}: "${alert.travel.words.replace(/[.!]+$/, '')}."` : `${alert.event} at ${stop.name} as you pass.`,
      }];
    });
  });
}

function alertState(alert: WeatherAlert): OutlookSignal['state'] {
  const warning = /warning/i.test(alert.event);
  if (warning && !/avalanche/i.test(alert.event) && alert.travel?.advice === 'against') return 'avoid';
  if (SEVERE_WARNING.test(alert.event)) return 'high';
  if (!WINTER_NOTICE.test(alert.event)) return null;
  return warning && alert.travel ? 'high' : 'elevated';
}

/** NWS stamps carry the place's own offset, so their wall-clock part compares directly with the rider's day there. */
export function inForceAt(alert: Pick<WeatherAlert, 'effective' | 'expires'>, date: string, minute: MinuteOfDay): boolean {
  if (![alert.effective, alert.expires].every((stamp) => /^\d{4}-\d\d-\d\dT\d\d:\d\d.*[+-]\d\d:\d\d$/.test(stamp))) return true; // can't tell: keep it
  const clock = `${date}T${String(Math.floor(minute / HOUR)).padStart(2, '0')}:${String(Math.floor(minute % HOUR)).padStart(2, '0')}`;
  return alert.effective.slice(0, 16) <= clock && clock < alert.expires.slice(0, 16);
}

/* -------------------------------------------------------------- road report */

/** The agency's report, for a drive that starts soon enough for it to describe. Later drives are the forecast's. */
function roadSignal(inputs: DayInputs, drive: DriveTime): OutlookSignal | null {
  const status = inputs.primaryRoadStatus;
  if (!status || !inputs.isToday || reportWeight(minutesAhead(inputs, drive.departure)) < 0.5) return null;
  if (status.status !== 'ok') return unavailableSignal('roads', 'No road report for this drive right now.');
  const report = status.data;
  if (report.condition === 'closed') return null; // `closureSignal` says it, for the direction it is true of
  const asOf = report.reportedAt ?? status.provenance.fetchedAt ?? null;
  const said = { about: 'roads', kind: 'live', source: report.agency ?? 'Road report', asOf } as const;
  const text = `${report.agency ?? 'Road report'}: ${describeRoadReport(report)}.`;
  const law = report.tractionLawInEffect || report.condition === 'chains-required';
  const snowy = report.condition === 'snow-packed' && (report.snowPackedShare ?? 1) >= OUTLOOK_CONFIG.snowPackedShare.elevated;
  if (law || snowy) return { ...said, state: 'elevated', text };
  const age = asOf === null ? Infinity : (Date.now() - Date.parse(asOf)) / 3_600_000;
  // Snow on a small part of the drive, an old report or a report of nothing is worth showing and settles nothing.
  const settles = report.reported === true && report.condition !== 'snow-packed' && age <= OUTLOOK_CONFIG.reportMaxAgeHours;
  return { ...said, state: settles ? 'favorable' : null, text };
}

/* ----------------------------------------------------------------- forecast */

const stopsOf = (inputs: DayInputs, direction: DriveDirection): DriveStop[] =>
  inputs.drive?.legs[direction].stops ?? [];

/** The longest stretch, in minutes, with no forecast point on it: from the door, between points, to the end. */
function longestGap(shares: number[], driveMinutes: Minutes): Minutes {
  const marks = [0, ...shares, 1];
  return driveMinutes * Math.max(...marks.slice(1).map((mark, index) => mark - marks[index]!));
}

const inches = (value: number): string => (value < 1 ? value.toFixed(1) : value.toFixed(1).replace(/\.0$/, ''));

function weatherSignal(inputs: DayInputs, direction: DriveDirection, drive: DriveTime): OutlookSignal {
  const { snowPerHourIn, recentSnowIn: recent, gustMph, visibilityMiles, forecastDays, forecastGapMinutes } = OUTLOOK_CONFIG;
  if (inputs.horizonDays > forecastDays) return unavailableSignal('weather', 'Too far out for an hour by hour road forecast.');
  const stops = stopsOf(inputs, direction);
  const hours = inputs.drive?.hours ?? {};
  const read = stops.flatMap((stop) => {
    const at = passingAt(drive.departure, drive.driveMinutes, stop);
    const hour = hourAt(hours[stop.id], at);
    return hour ? [{ stop, at, hour, fallen: recentSnowIn(hours[stop.id], at) ?? hour.snowfallIn }] : [];
  });
  if (read.length === 0) return unavailableSignal('weather', 'No forecast for the road right now.');

  // Each reading as a share of what counts as high, so the worst of four different units can be named.
  const over = (value: number, line: { elevated: number; high: number }) => (value >= line.high ? 2 + value / line.high : value >= line.elevated ? 1 + value / line.high : 0);
  const concerns = read
    .flatMap(({ stop, at, hour, fallen }) => {
      const when = () => `around ${formatClock(Math.round(at / 30) * 30)}`;
      return [
        { rank: over(hour.snowfallIn, snowPerHourIn), say: () => `About ${inches(hour.snowfallIn)}" of snow an hour at ${stop.name} ${when()}.` },
        { rank: over(fallen, recent), say: () => `About ${inches(fallen)}" of new snow at ${stop.name} in the three hours before you pass, ${when()}.` },
        { rank: over(hour.gustMph, gustMph), say: () => `Gusts near ${hour.gustMph} mph at ${stop.name} ${when()}.` },
        {
          rank:
            hour.visibilityMiles <= visibilityMiles.high && hour.snowfallIn >= visibilityMiles.snowIn.high ? 2 : hour.visibilityMiles <= visibilityMiles.elevated && hour.snowfallIn >= visibilityMiles.snowIn.elevated ? 1 : 0,
          say: () => `Snow and visibility under ${hour.visibilityMiles <= visibilityMiles.high ? 'a quarter mile' : 'a mile'} at ${stop.name} ${when()}.`,
        },
      ];
    })
    .sort((a, b) => b.rank - a.rank);
  const worst = concerns[0]!;
  const provenance = inputs.drive?.weather?.status === 'ok' ? inputs.drive.weather.provenance : inputs.weather.status === 'ok' ? inputs.weather.provenance : null;
  const said = { about: 'weather', kind: 'forecast', source: provenance?.source === 'demo' ? 'Demo forecast' : 'Open-Meteo', asOf: provenance?.fetchedAt ?? null } as const;
  if (worst.rank > 0) return { ...said, state: worst.rank >= 2 ? 'high' : 'elevated', text: worst.say() };

  const onlyMountain = read.every(({ stop }) => stop.id === AT_MOUNTAIN);
  if (longestGap(read.map(({ stop }) => stop.share), drive.driveMinutes) > forecastGapMinutes || read.length < stops.length / 2) {
    return unavailableSignal('weather', onlyMountain ? `We only have a forecast for ${inputs.mountain.name}, not for the road there.` : 'The forecast covers only part of this drive.', said.source);
  }
  return { ...said, state: 'favorable', text: onlyMountain ? `No heavy snow forecast at ${inputs.mountain.name}, the only point we have on this drive.` : 'No heavy snow or strong wind forecast on the road as you pass.' };
}

/* ------------------------------------------------------------------ traffic */

function trafficSignal(inputs: DayInputs, direction: DriveDirection, drive: DriveTime | null): OutlookSignal {
  const curve = direction === 'outbound' ? inputs.outbound : inputs.inbound;
  if (!drive || curve.status !== 'ok') return unavailableSignal('traffic', 'No drive time for this trip right now.');

  const reading = inputs.readings?.[direction];
  const fresh = reading && Date.now() - Date.parse(reading.segment.updatedAt) <= READING_MAX_AGE_MINUTES * 60_000;
  if (reading && fresh && minutesAhead(inputs, drive.departure) < READING_FADE_MINUTES / 2) {
    const over = reading.segment.minutes - reading.freeFlowMinutes;
    const { elevated, high } = OUTLOOK_CONFIG.liveDelayMinutes;
    return {
      about: 'traffic',
      state: over >= high ? 'high' : over >= elevated ? 'elevated' : 'favorable',
      kind: 'live',
      source: reading.agency,
      asOf: reading.segment.updatedAt,
      text:
        over >= 5
          ? `${reading.agency} has ${reading.segment.name} at ${formatDuration(reading.segment.minutes)}, ${formatDuration(over)} over an empty road.`
          : `${reading.agency} has ${reading.segment.name} at ${formatDuration(reading.segment.minutes)}, about what an empty road takes.`,
    };
  }

  const source = curve.provenance.source === 'demo' ? 'Demo traffic model' : 'Usual ski traffic';
  const said = { about: 'traffic', kind: 'typical', source, asOf: null } as const;
  const leg = inputs.drive?.legs[direction].leg;
  if (leg && curve.provenance.source === 'estimate') {
    const delays = delaysAlong(leg, inputs.date, drive.departure).sort((a, b) => b.minutes - a.minutes);
    // To the nearest five: these sizes are our estimates.
    const total = Math.round(delays.reduce((sum, delay) => sum + delay.minutes, 0) / 5) * 5;
    if (total >= OUTLOOK_CONFIG.typicalDelayMinutes.elevated) {
      return { ...said, state: 'elevated', text: `Usually ${total} minutes slower than an empty road, mostly at ${delays[0]!.bottleneck.name}.` };
    }
    return { ...said, state: 'favorable', text: total >= 5 ? `Usually about ${total} minutes slower than an empty road at this hour.` : 'Usually no real slowdown at this hour.' };
  }
  const { congestion } = travelAt(curve.data, drive.departure);
  return congestion >= 0.62
    ? { ...said, state: 'elevated', text: 'Usually heavy traffic at this hour.' }
    : { ...said, state: 'favorable', text: congestion >= 0.3 ? 'Usually some slow going at this hour.' : 'Usually light traffic at this hour.' };
}

/* --------------------------------------------------------------------- risk */

/** A drive nobody should be talked into: under this the verdict is SLEEP IN., whatever fell. */
export const AVOID_TRAVEL_CEILING = 45;

/** High risk and avoid, as the existing risk system carries them: a named warning and a cap, never a factor. */
export function travelRisk(outlook: TravelOutlook): DayRisk | null {
  if (outlook.state !== 'high' && outlook.state !== 'avoid') return null;
  const { because } = outlook;
  return {
    key: 'travel',
    severity: 'serious',
    title: outlookTitle(outlook),
    detail: because.text,
    source: because.about === 'alert' ? 'NWS' : because.kind === 'forecast' ? 'forecast' : because.about === 'traffic' ? 'live traffic' : 'road report',
    ...(outlook.state === 'avoid' && { ceiling: AVOID_TRAVEL_CEILING }),
  };
}
