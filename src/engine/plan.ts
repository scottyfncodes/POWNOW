import {
  DEFAULT_PREFERENCES,
  DEFAULT_WEIGHTS,
  OPTIMIZER_CONFIG,
  type RiderPreferences,
  type ScoringWeights,
} from '@/config/weights';
import type { DateKey } from '@/domain/dates';
import { resortSourceFor } from '@/data/resortSources';
import { passCovering, passOn } from '@/data/passes';
import { parkingRuleOn } from '@/domain/parking';
import type { Mountain, Origin } from '@/domain/mountain';
import { NON_SKIABLE_STATES } from '@/domain/mountainStatus';
import {
  cannotMakeIt,
  type DataSourceStatus,
  type DriveRange,
  type HighwayRead,
  type HomeOption,
  type NoCallCause,
  type Recommendation,
  type ReturnOption,
  ROUTE_ESTIMATE_PROVIDER,
  type SkiDayPlan,
  type StayOrGoAdvice,
  type TimelineEvent,
  type TravelBasis,
} from '@/domain/plan';
import {
  confidenceForHorizon,
  type Availability,
  displayStatus,
  observationForHorizon,
  type Provenance,
} from '@/domain/provenance';
import { describeRoadReport } from '@/domain/road';
import { formatClock, formatDuration, type MinuteOfDay } from '@/domain/time';
import type { ProviderContext, ProviderRegistry } from '@/providers/types';
import { comparisonFor, headlineFor, NO_CALL_VERDICT, reasonsFor, roundTripEdge, timingVerdict, tradeoffsAgainst, verdictFor } from './explain';
import { delaysAlong, heavyNow, READING_MAX_AGE_MINUTES } from './corridor';
import { type DayInputs, loadDayInputs, makeContext } from './inputs';
import { buildOffSeasonMessage } from './offSeasonMessages';
import { classifyOperationalState, noCallReason } from './operationalState';
import { homewardOptions, optimizeDay } from './optimize';
import { travelOutlook } from './outlook';
import { driveNotWorthIt, otherPicks, stayHomeReason } from './picks';
import { mountainsInReach } from './routing';
import { scoreDay } from './scoring';
import { buildSnowClock, resolveOperations, resolveWeather } from './snowClock';
import { trafficLightFor } from './travel';
import { seasonFor, shortDate } from './season';
import { classifySnowState } from './snowState';

export interface PlanOptions {
  preferences?: RiderPreferences;
  weights?: ScoringWeights;
}

/**
 * Turn one mountain's data into a complete, timed, explained ski day.
 * Everything above this function consumes plans; everything below produces
 * numbers.
 */
export function buildPlan(inputs: DayInputs, options: PlanOptions = {}): SkiDayPlan {
  const preferences = options.preferences ?? DEFAULT_PREFERENCES;
  const weights = options.weights ?? DEFAULT_WEIGHTS;

  const snowClock = buildSnowClock(inputs, {
    preferences: {
      powderPreference: preferences.powderPreference,
      crowdTolerance: preferences.crowdTolerance,
    },
  });

  const optimized = optimizeDay(inputs, snowClock, { preferences, weights });
  const score = scoreDay({
    inputs,
    clock: snowClock,
    departure: optimized.departure,
    ret: optimized.ret,
    preferences,
    weights,
  });

  const weather = resolveWeather(inputs);
  const hasSnow = weather.overnightSnowIn >= 1.5;
  const snowState = classifySnowState(inputs, snowClock);
  const caveats = collectCaveats(inputs, optimized.unavailableReason);
  const travelBasis = travelBasisOf(inputs);
  if (travelBasis === 'estimate' && optimized.departure) caveats.push(ESTIMATE_CAVEAT);

  const { state: operationalState, reason: operationalReason } = classifyOperationalState(inputs);
  const offSeasonMessage = NON_SKIABLE_STATES.has(operationalState)
    ? buildOffSeasonMessage(
        operationalState,
        operationalReason,
        inputs.mountain,
        inputs.date,
        inputs.weather.status === 'ok' ? inputs.weather.data : null,
      )
    : null;
  const noCall = offSeasonMessage ? null : noCallReason(inputs, operationalState);
  // noCallReason checks the weather first, so with no forecast the cause is always the weather.
  const noCallCause: NoCallCause | null = noCall === null ? null : inputs.weather.status === 'ok' ? 'lift-report' : 'weather';
  // With no weather feed the clock's "best window" is shaped by neutral
  // stand-in values, not snow. Timing still runs on it, but nothing shown to
  // a person may name a snow window the data never described.
  const pass = passOn(inputs.mountain, preferences.passes, inputs.date);
  const outlook = travelOutlook(inputs, optimized.departure, optimized.ret);
  const notWorthIt = driveNotWorthIt(optimized.departure, optimized.ret, outlook, preferences.sleepVsSend);
  const shownClock = snowState === 'unavailable' ? { ...snowClock, prime: null } : snowClock;

  return {
    mountain: inputs.mountain,
    origin: inputs.origin,
    date: inputs.date,
    isToday: inputs.isToday,
    score,
    snowClock: shownClock,
    snowState,
    freshSnowIn: inputs.weather.status === 'ok' ? inputs.weather.data.overnightSnowIn : null,
    baseConditions: inputs.weather.status === 'ok' ? inputs.weather.data.base : null,
    peakConditions: inputs.weather.status === 'ok' ? inputs.weather.data.peak : null,
    hourlyWeather: inputs.weather.status === 'ok' ? inputs.weather.data.hourly : null,
    snowHistory: inputs.weather.status === 'ok' ? inputs.weather.data.snowHistory : null,
    modelSnowDepthIn: inputs.weather.status === 'ok' ? inputs.weather.data.modelSnowDepthIn : null,
    snowpack: inputs.snowpack.status === 'ok' ? inputs.snowpack.data : null,
    operationalState,
    operations: inputs.operations.status === 'ok' ? inputs.operations.data : null,
    offSeasonMessage,
    noCall,
    noCallCause,
    ticket: inputs.ticket.status === 'ok' ? inputs.ticket.data : null,
    ticketPurchaseUrl: resortSourceFor(inputs.mountain.id).officialPurchaseUrl,
    passCoverage: pass?.covers ? pass.pass : null,
    passNote: pass?.note ?? null,
    passMatters: pass?.matters ?? false,
    parkingRule: inputs.parking.status === 'ok' ? parkingRuleOn(inputs.parking.data, inputs.date, optimized.departure?.arrival ?? null) : null,
    alerts: inputs.alerts.status === 'ok' ? inputs.alerts.data : [],
    parking: inputs.parking,
    dataSources: buildDataSources(inputs),
    departure: optimized.departure,
    timingIssue: optimized.timingIssue,
    timingNote: optimized.departure ? null : optimized.unavailableReason,
    departureOptions: optimized.departureOptions,
    leaveWindow: optimized.leaveWindow,
    return: optimized.ret,
    returnOptions: optimized.returnOptions,
    homeWindow: optimized.homeWindow,
    homeOptions: homewardOptions(inputs, snowClock, preferences),
    driveRange:
      travelBasis === 'estimate' && optimized.departure && optimized.ret
        ? {
            outbound: driveRange(optimized.departure.driveMinutes, freeFlowOf(inputs, inputs.outbound)),
            return: driveRange(optimized.ret.driveMinutes, freeFlowOf(inputs, inputs.inbound)),
          }
        : null,
    routeDistanceMiles: routeDistanceMiles(inputs),
    routeLabel: routeLabel(inputs),
    routeEnds: routeEnds(inputs),
    timeline: buildTimeline(inputs, shownClock, snowState, optimized.departure, optimized.ret),
    headline: headlineFor(inputs, snowClock, score),
    verdict: noCall ? NO_CALL_VERDICT : (timingVerdict(optimized.timingIssue, inputs.isToday) ?? (notWorthIt ? verdictFor(0, hasSnow) : verdictFor(score.score, hasSnow))),
    notWorthIt,
    reasons: reasonsFor(inputs, snowClock, score),
    tradeoffs: [],
    provenance: planProvenance(inputs),
    travelBasis,
    highway: highwayOf(inputs, optimized.departure?.departure ?? null, optimized.ret?.departure ?? null),
    ...roadReportOf(inputs),
    outlook,
    caveats,
  };
}

/** Stronger drive data ranks first when scores are compared (see the sort in `recommend`). */
const BASIS_RANK: Record<TravelBasis, number> = { traffic: 0, estimate: 1, none: 2 };

/** Said on every plan timed on the route estimate, so no drive time reads as verified. */
export const ESTIMATE_CAVEAT = 'Drive times are estimated from the route, typical ski traffic and any road report, not live traffic.';

/** The free-flow time of the route a curve was drawn for. */
const freeFlowOf = (inputs: DayInputs, curve: DayInputs['outbound']): number | null =>
  curve.status === 'ok' ? (inputs.routes.find((route) => route.id === curve.data.routeId)?.freeFlowMinutes ?? null) : null;

/**
 * An estimated drive as a span. The usual rush is the uncertain part: checked against CDOT over three holiday
 * afternoons it came at full size on none of them (`docs/checking-i70.md`), and a storm can make it far worse.
 * So the short end keeps a quarter of the delay and the long end has half as much again, with a tenth of the
 * empty-road time as the least it can be off by. To the nearest five minutes, which is all the precision there is.
 */
export function driveRange(minutes: number, freeFlow: number | null): DriveRange {
  const empty = Math.min(minutes, freeFlow ?? minutes);
  const delay = minutes - empty;
  const five = (value: number) => Math.round(value / 5) * 5;
  const from = five(empty + delay * 0.25);
  return { from, to: Math.max(from + 5, five(minutes + Math.max(empty * 0.1, delay * 0.5))) };
}

/** Reasons for a missing road report that the app wrote for riders; any other reason reads as a generic outage. */
const RIDER_ROAD_NOTES = /not connected yet|switched off|does not report|no state road report|right-now fact|did not answer/i;

/** The primary route's road report, attributed, or why there is none (see `SkiDayPlan.roadReport`). */
function roadReportOf(inputs: DayInputs): Pick<SkiDayPlan, 'roadReport' | 'roadReportNote'> {
  const status = inputs.primaryRoadStatus;
  if (!status) return { roadReport: null, roadReportNote: null };
  if (status.status === 'ok') {
    return {
      roadReport: {
        agency: status.data.agency ?? 'Road report',
        text: describeRoadReport(status.data),
        condition: status.data.condition,
        updatedAt: status.data.sourceTimestamp,
        scope: status.data.scope ?? null,
        checkedAt: status.provenance.fetchedAt ?? null,
        sourceUrl: status.data.sourceUrl ?? null,
        sourceName: status.data.sourceName ?? null,
      },
      roadReportNote: null,
    };
  }
  return { roadReport: null, roadReportNote: RIDER_ROAD_NOTES.test(status.reason) ? status.reason : 'No road report for this route right now.' };
}

/** The usual slow spots on each leg at this plan's own times, and the agency's measurement of each leg today. */
function highwayOf(inputs: DayInputs, leave: MinuteOfDay | null, head: MinuteOfDay | null): SkiDayPlan['highway'] {
  const read = (curve: DayInputs['outbound'], direction: 'outbound' | 'return', departure: MinuteOfDay | null): HighwayRead | null => {
    const leg = curve.status === 'ok' ? inputs.drive?.legs[direction].leg : null;
    if (!leg) return null;
    const slowSpots =
      departure === null || travelBasisOf(inputs) !== 'estimate'
        ? []
        : delaysAlong(leg, inputs.date, departure)
            .filter((delay) => delay.minutes >= MIN_SLOW_SPOT_MINUTES)
            .map(({ bottleneck, at, minutes, timing, size, sources }) => ({
              name: bottleneck.name,
              at,
              minutes: Math.round(minutes),
              timing,
              size,
              sources: sources.flatMap((id) => leg.profile.sources[id] ?? []),
            }));
    return { slowSpots, reading: inputs.readings?.[direction] ?? null };
  };
  const outbound = read(inputs.outbound, 'outbound', leave);
  const back = read(inputs.inbound, 'return', head);
  return outbound || back ? { outbound: outbound ?? NO_READ, return: back ?? NO_READ } : null;
}
/** A minute here or there is not a slow spot anyone needs told about. */
const MIN_SLOW_SPOT_MINUTES = 1.5;
const NO_READ: HighwayRead = { slowSpots: [], reading: null };

/** What a plan's drive times rest on (see `TravelBasis`). */
export function travelBasisOf(inputs: DayInputs): TravelBasis {
  if (inputs.outbound.status !== 'ok') return 'none';
  return inputs.outbound.provenance.provider === ROUTE_ESTIMATE_PROVIDER ? 'estimate' : 'traffic';
}

/** Google's real reported distance when the traffic feed is live; the pre-authored/estimated route figure otherwise. Never invented. */
function routeDistanceMiles(inputs: DayInputs): number | null {
  if (inputs.outbound.status === 'ok') return inputs.outbound.data.distanceMiles;
  const primary = inputs.routes.find((route) => route.isPrimary) ?? inputs.routes[0];
  return primary?.distanceMiles ?? null;
}

function routeLabel(inputs: DayInputs): string | null {
  if (inputs.outbound.status === 'ok') return inputs.outbound.data.routeLabel;
  const primary = inputs.routes.find((route) => route.isPrimary) ?? inputs.routes[0];
  return primary?.label ?? null;
}

function routeEnds(inputs: DayInputs): SkiDayPlan['routeEnds'] {
  const id = inputs.outbound.status === 'ok' ? inputs.outbound.data.routeId : null;
  const route = inputs.routes.find((candidate) => candidate.id === id) ?? inputs.routes.find((candidate) => candidate.isPrimary) ?? inputs.routes[0];
  return route ? { origin: route.originPoint, destination: route.destinationPoint } : null;
}

function planProvenance(inputs: DayInputs): Provenance {
  const first = [inputs.weather, inputs.operations, inputs.outbound].find(
    (availability) => availability.status === 'ok',
  );
  if (first && first.status === 'ok') return first.provenance;
  return {
    source: inputs.usingDemoData ? 'demo' : 'live',
    observation: observationForHorizon(inputs.horizonDays),
    confidence: confidenceForHorizon(inputs.horizonDays),
    provider: 'none',
    horizonDays: inputs.horizonDays,
  };
}

/** One row per independent feed, so a single disclosure can show all six at once. */
function buildDataSources(inputs: DayInputs): DataSourceStatus[] {
  const row = (label: string, availability: Availability<unknown>, sourceUrl?: string): DataSourceStatus => ({
    label,
    status: displayStatus(availability),
    provider: availability.status === 'ok' ? availability.provenance.provider : availability.provider,
    fetchedAt: availability.status === 'ok' ? availability.provenance.fetchedAt : undefined,
    attribution: availability.status === 'ok' ? availability.provenance.attribution : undefined,
    sourceUrl,
  });

  const opsSourceUrl = inputs.operations.status === 'ok' ? inputs.operations.data.sourceUrl : undefined;

  const parkingSourceUrl = inputs.parking.status === 'ok' ? (inputs.parking.data.infoUrl ?? undefined) : undefined;
  const snowpackUrl = inputs.snowpack.status === 'ok' ? inputs.snowpack.data.sourceUrl : undefined;

  const rows = [
    row('Weather', inputs.weather),
    row('Snowpack', inputs.snowpack, snowpackUrl),
    row('Traffic', inputs.outbound),
    row('Lift operations', inputs.operations, opsSourceUrl),
    row('Alerts', inputs.alerts),
    row('Parking', inputs.parking, parkingSourceUrl),
  ];

  // Ticket price only gets a row when a source actually answered; no resort publishes one live.
  if (inputs.ticket.status === 'ok') rows.push(row('Ticket price', inputs.ticket));

  // CDOT's measured highway times: asked for today, on a route that uses a highway it times.
  if (inputs.corridorTimes) rows.push(row('Highway times', inputs.corridorTimes));

  // Roads only gets a row when there was a corridor to ask about at all —
  // an origin/mountain pair with no routes has nothing to report here.
  if (inputs.primaryRoadStatus) rows.push(row('Roads', inputs.primaryRoadStatus));

  return rows;
}

function collectCaveats(inputs: DayInputs, timingReason: string | null): string[] {
  const caveats: string[] = [];
  if (inputs.weather.status === 'unavailable') {
    caveats.push("Weather's being weird. We can't confidently call the snow.");
  }
  if (inputs.operations.status === 'unavailable') {
    caveats.push("Lift report isn't talking. Terrain and opening times are assumptions.");
  }
  // Crowds and ticket prices have no live source for any resort, so their
  // absence isn't news worth a caveat on every plan. The score breakdown
  // still says they count as neutral.
  if (inputs.closedCorridors.length > 0) {
    caveats.push(`${inputs.closedCorridors.join(', ')} closed. Routing around it wasn't possible from here today.`);
  }
  if (inputs.outbound.status === 'unavailable' || inputs.inbound.status === 'unavailable') {
    const timeoutPattern = /took too long|timed out/i;
    const isSlowWake =
      (inputs.outbound.status === 'unavailable' && timeoutPattern.test(inputs.outbound.reason)) ||
      (inputs.inbound.status === 'unavailable' && timeoutPattern.test(inputs.inbound.reason));
    caveats.push(
      isSlowWake
        ? "Road intel is offline. We'll show the mountain, but we're not going to fake the drive. (Our traffic service naps when it's quiet and can take ~15 seconds to wake up. Try again in a moment.)"
        : "Road intel is offline. We'll show the mountain, but we're not going to fake the drive.",
    );
  } else if (timingReason) {
    caveats.push(timingReason);
  }
  return caveats;
}

function buildTimeline(
  inputs: DayInputs,
  snowClock: SkiDayPlan['snowClock'],
  snowState: SkiDayPlan['snowState'],
  departure: SkiDayPlan['departure'],
  ret: SkiDayPlan['return'],
): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const ops = resolveOperations(inputs);

  if (departure) {
    events.push({
      kind: 'leave',
      minute: departure.departure,
      label: `Leave ${inputs.origin.shortName}`,
      detail: formatDuration(departure.driveMinutes),
      emphasis: true,
    });
    events.push({
      kind: 'arrive',
      minute: departure.arrival,
      label: 'Arrive',
      detail: `First turn ${formatClock(departure.firstTurn)}`,
    });
  }

  if (ops.expectedOpen > ops.scheduledOpen) {
    events.push({
      kind: 'lifts-late',
      minute: ops.expectedOpen,
      label: 'Lifts turn (running late)',
      detail: `Scheduled ${formatClock(ops.scheduledOpen)}`,
    });
  }

  if (snowClock.prime) {
    // The window is always named (it's the day's best relative stretch), but
    // it only gets called "PRIME SNOW" when snowState agrees the snow itself
    // is genuinely good — see engine/snowState.ts.
    events.push({
      kind: 'window',
      minute: snowClock.prime.start,
      label: snowState === 'prime' ? 'PRIME SNOW' : 'BEST WINDOW',
      detail: `through ${formatClock(snowClock.prime.end)}`,
      emphasis: snowState === 'prime',
    });
    const fade = snowClock.points.find(
      (point) =>
        point.minute > snowClock.prime!.end && point.quality < snowClock.prime!.averageQuality - 12,
    );
    if (fade) {
      events.push({ kind: 'fade', minute: fade.minute, label: 'Snow quality starts fading' });
    }
  }

  if (ret) {
    if (ret.departure > snowClock.close) {
      events.push({
        kind: 'last-chair',
        minute: snowClock.close,
        label: 'Last chair',
        detail: ret.departure - snowClock.close >= 20 ? `Wait out the usual rush: ${formatDuration(ret.departure - snowClock.close)}` : undefined,
      });
    }
    events.push({
      kind: 'head-home',
      minute: ret.departure,
      label: 'BEST TIME TO HEAD HOME',
      detail: formatDuration(ret.driveMinutes),
      emphasis: true,
    });
    events.push({ kind: 'home', minute: ret.homeArrival, label: 'Home' });
  }

  return events.sort((a, b) => a.minute - b.minute);
}

/** ---- Multi-mountain recommendation -------------------------------------- */

export interface RecommendOptions extends PlanOptions {
  mountains: Mountain[];
  origin: Origin;
  date: DateKey;
  today: DateKey;
  now: MinuteOfDay;
}

/** Close enough behind the pick to be worth explaining it against. */
const RIVALS_COMPARED = 3;

export async function recommend(
  registry: ProviderRegistry,
  options: RecommendOptions,
): Promise<Recommendation> {
  const context: ProviderContext = makeContext(options.date, options.today, options.now);
  const preferences = options.preferences ?? DEFAULT_PREFERENCES;
  const reachable = mountainsInReach(options.mountains, options.origin);
  // "Only my passes" narrows the field to mountains the rider can ski on a
  // pass they hold. If that leaves nothing, the filter is ignored rather
  // than answering with an error — a rider with an Epic Pass in Durango
  // still deserves an answer, just not one that pretends Purgatory is free.
  const onPass = reachable.filter((mountain) => passCovering(mountain, preferences.passes, options.date) !== null);
  const candidates = preferences.onlyMyPasses && preferences.passes.length > 0 && onPass.length > 0 ? onPass : reachable;

  const inputs = await Promise.all(
    candidates.map((mountain) => loadDayInputs(registry, mountain, options.origin, context)),
  );

  const plans = inputs
    .map((dayInputs) => buildPlan(dayInputs, options))
    // A closed or preseason mountain is never recommended, whatever its
    // weather would score; a day we can't call never outranks one we can,
    // since its score is built on neutral stand-ins; and a day that can't be
    // driven (past the rider's drive limit, too late to ski, no route) never
    // outranks one that can; and a mountain never outranks another on weaker
    // drive data (a traffic curve, then the route estimate). A day worth
    // the drive comes before every day that isn't.
    .sort(
      (a, b) =>
        Number(isNotSkiable(a)) - Number(isNotSkiable(b)) ||
        Number(a.noCall !== null) - Number(b.noCall !== null) ||
        Number(a.departure === null) - Number(b.departure === null) ||
        Number(a.notWorthIt !== null) - Number(b.notWorthIt !== null) ||
        BASIS_RANK[a.travelBasis] - BASIS_RANK[b.travelBasis] ||
        b.score.raw - a.score.raw ||
        b.score.uncappedRaw - a.score.uncappedRaw,
    );

  const best = plans[0];
  if (!best) {
    throw new Error('No mountains are reachable from this starting point.');
  }

  const alternatives = plans.slice(1);
  for (const plan of alternatives) {
    plan.tradeoffs = tradeoffsAgainst(plan.score, best.score);
  }

  const caveats = [...new Set(plans.flatMap((plan) => plan.caveats))];
  const noneOpen = plans.every(isNotSkiable);
  const noneConfirmedOpen = plans.every((plan) => isNotSkiable(plan) || plan.noCall !== null);
  const nextOpening = noneConfirmedOpen ? soonestOpening(plans, options.date) : null;
  const noCallCause: NoCallCause | null =
    noneConfirmedOpen && !noneOpen
      ? plans.some((plan) => !isNotSkiable(plan) && plan.noCallCause === 'weather')
        ? 'weather'
        : 'lift-report'
      : null;
  const callable = plans.filter((plan) => !isNotSkiable(plan) && plan.noCall === null);
  const cannotMake =
    callable.length > 0 && callable.every(cannotMakeIt)
      ? callable.some((plan) => plan.timingIssue === 'too-late')
        ? 'too-late'
        : 'too-far'
      : null;
  // The runner-up the winner is explained against must be a real day too:
  // comparing with a closed, uncallable or out of reach mountain compares with stand-ins.
  const rivals = callable.filter((plan) => plan !== best && !cannotMakeIt(plan));
  const rival = rivals[0];
  const nothingToPick = noneConfirmedOpen || cannotMake !== null;

  // "today", or "on Dec 19": these lines are also read about a day being planned ahead.
  const when = options.date === options.today ? 'today' : `on ${shortDate(options.date)}`;

  return {
    date: options.date,
    origin: options.origin,
    best,
    alternatives,
    all: plans,
    comparison: noneOpen
      ? noneOpenLine(plans.length, nextOpening, when)
      : noneConfirmedOpen
        ? noneConfirmedLine(plans, nextOpening, when)
        : cannotMake
          ? cannotMakeLine(cannotMake, preferences.maxDriveMinutes, when)
          : rival
            ? (roundTripEdge(best, rivals.slice(0, RIVALS_COMPARED)) ?? comparisonFor(best, rival))
            : callable.length > 1
              ? `The only mountain in reach you can make a day of ${when}.`
              : `The only mountain in reach confirmed open ${when}.`,
    others: nothingToPick ? [] : otherPicks(best, callable),
    stayHome: nothingToPick ? null : stayHomeReason(best, callable),
    generatedAt: new Date().toISOString(),
    usingDemoData: registry.usingDemoData,
    caveats,
    noneOpen,
    noneConfirmedOpen,
    cannotMake,
    noCallCause,
    nextOpening,
  };
}

/** The plain answer when mountains are open and the rider can't make a day of any of them. */
function cannotMakeLine(cause: 'too-late' | 'too-far', maxDriveMinutes: number, when: string): string {
  if (cause === 'too-far') return `Every open mountain is past the ${formatDuration(maxDriveMinutes)} you said you'd drive.`;
  return when === 'today'
    ? "Too late to ski today. The drive leaves no real time before the lifts close."
    : `The drive leaves too little time to ski any mountain ${when}.`;
}

/** The plain answer when nothing in the field is open. */
export function noneOpenLine(count: number, next: Recommendation['nextOpening'], when = 'today'): string {
  const field = count === 1 ? 'The one mountain in reach is' : `None of the ${count} mountains in reach are`;
  const first = next
    ? ` First to open: ${next.shortName}, ${shortDate(next.date)}${next.status === 'projected' ? ' (projected)' : ''}.`
    : ' No opening dates announced yet.';
  return `${count === 1 ? `${field} not open ${when}.` : `${field} open ${when}.`}${first}`;
}

/**
 * Nothing can be called. Each missing feed is named for what it is: a
 * weather outage is never reported as missing lift reports, and when the
 * forecast is what's missing the line says which lift and road reports did
 * come through.
 */
export function noneConfirmedLine(plans: SkiDayPlan[], next: Recommendation['nextOpening'], when = 'today'): string {
  const couldBeOpen = plans.filter((plan) => !isNotSkiable(plan));
  const noWeather = couldBeOpen.filter((plan) => plan.noCallCause === 'weather');
  const noLifts = couldBeOpen.filter((plan) => plan.noCallCause === 'lift-report');

  if (noWeather.length > 0) {
    const whose =
      noWeather.length < couldBeOpen.length
        ? `${noWeather.length} of the ${couldBeOpen.length} mountains that could be open`
        : couldBeOpen.length === 1
          ? 'the one mountain that could be open'
          : `any of the ${couldBeOpen.length} mountains that could be open`;
    const liftsSilent =
      noLifts.length === 0 ? '' : noLifts.length === 1 ? ' One more has no lift report.' : ` ${noLifts.length} more have no lift report.`;
    return `No weather forecast came through for ${whose}, so there's no snow to judge the day on.${liftsSilent}${feedsIn(noWeather)} Try again in a few minutes.`;
  }

  const silentPart =
    noLifts.length === 1 ? ' One has no lift report, so check before you go.' : ` ${noLifts.length} have no lift report, so check before you go.`;
  const first = next ? ` First announced opening: ${next.shortName}, ${shortDate(next.date)}${next.status === 'projected' ? ' (projected)' : ''}.` : '';
  return `Nothing in reach is confirmed open ${when}.${noLifts.length > 0 ? silentPart : ''}${first}`;
}

/** " Lift reports: 15 of 25 in. Road reports: 12 of 14 in." for the mountains in `plans`. */
function feedsIn(plans: SkiDayPlan[]): string {
  const lifts = plans.filter((plan) => plan.operations !== null).length;
  const roads = plans.flatMap((plan) => plan.dataSources.filter((row) => row.label === 'Roads'));
  const roadsIn = roads.filter((row) => row.status !== 'unavailable').length;
  const roadPart = roads.length > 0 ? ` Road reports: ${roadsIn} of ${roads.length} in.` : '';
  return ` Lift reports: ${lifts} of ${plans.length} in.${roadPart}`;
}

export const isNotSkiable = (plan: SkiDayPlan): boolean => NON_SKIABLE_STATES.has(plan.operationalState);

/** The earliest announced opening day after `date` among the field, from each resort's own published date. */
function soonestOpening(plans: SkiDayPlan[], date: DateKey): Recommendation['nextOpening'] {
  let soonest: Recommendation['nextOpening'] = null;
  for (const plan of plans) {
    const opening = seasonFor(plan.mountain, date).opening;
    if (!opening?.date || opening.status === 'tbd' || opening.date <= date) continue;
    if (!soonest || opening.date < soonest.date) {
      soonest = { mountainId: plan.mountain.id, shortName: plan.mountain.shortName, date: opening.date, status: opening.status };
    }
  }
  return soonest;
}

/** ---- Stay or go --------------------------------------------------------- */

/** What the road home is doing this minute, when something measured it recently enough to say so. */
function roadHomeNow(plan: SkiDayPlan, nowMs: number): { heavy: boolean; words: string } | null {
  const reading = plan.highway?.return.reading;
  if (!reading || nowMs - Date.parse(reading.segment.updatedAt) > READING_MAX_AGE_MINUTES * 60_000) return null;
  return {
    heavy: heavyNow(reading),
    words: `${reading.agency} has ${reading.segment.name} at ${formatDuration(reading.segment.minutes)} right now, ${formatDuration(reading.freeFlowMinutes)} when it's empty.`,
  };
}

/**
 * Mid-afternoon, standing at the base, phone out: should I get in the car or
 * take another lap? A navigation app can tell you how long the drive is right
 * now. Only a model of the *whole curve* can tell you to wait.
 *
 * Anything said about traffic in the present tense rests on a measurement of
 * the road (`basis: 'live'`). Otherwise the words are "usually", and the UI
 * labels them an estimate.
 */
export function stayOrGo(
  plan: SkiDayPlan,
  now: MinuteOfDay,
  { config = OPTIMIZER_CONFIG, nowMs = Date.now() }: { config?: typeof OPTIMIZER_CONFIG; nowMs?: number } = {},
): StayOrGoAdvice {
  const live = roadHomeNow(plan, nowMs);
  const basis = live ? 'live' : 'estimate';
  const leaveNow = homeOptionAt(plan.homeOptions, now);

  if (!leaveNow) {
    return {
      now,
      verdict: 'go-now',
      headline: 'HEAD OUT.',
      detail: live ? `Nothing left to wait for today. ${live.words}` : 'Nothing left to wait for today.',
      basis,
      leaveNow: null,
      leaveLater: null,
      minutesToWait: 0,
    };
  }

  const best = plan.homeOptions.reduce((top, option) => (option.departure > now && option.value > top.value ? option : top), leaveNow);
  const wait = best.departure - now;

  if (wait <= config.returnStepMinutes) {
    return {
      now,
      verdict: 'window-open',
      headline: 'THIS IS THE WINDOW.',
      detail: `Leave now and you're home around ${formatClock(leaveNow.homeArrival)}. ${live ? live.words : "Waiting doesn't usually help from here."}`,
      basis,
      leaveNow,
      leaveLater: null,
      minutesToWait: 0,
    };
  }

  // What waiting buys is time on the mountain, and sometimes a shorter drive: say which. Home is nearly always
  // later for it, and the card gives both arrivals.
  const driveChange = best.driveMinutes - leaveNow.driveMinutes;
  const eases = driveChange <= -NOTICEABLE_DRIVE_MINUTES;
  const heavy = eases && (live ? live.heavy : leaveNow.trafficLight === 'red');
  const drive = eases
    ? `the drive usually runs about ${formatDuration(-driveChange)} shorter`
    : driveChange >= NOTICEABLE_DRIVE_MINUTES
      ? `the drive usually runs about ${formatDuration(driveChange)} longer`
      : 'the drive is usually about the same';
  const trade = `By ${formatClock(best.departure)} ${drive}, and you get ${formatDuration(wait)} more up here.`;

  return {
    now,
    verdict: 'stay',
    headline: heavy ? (live ? "DON'T LEAVE YET." : 'USUALLY HEAVY AROUND NOW.') : wait <= 60 ? 'ONE MORE LAP.' : 'STAY A WHILE.',
    detail: live ? `${live.words} ${trade}` : trade,
    basis,
    leaveNow,
    leaveLater: best,
    minutesToWait: wait,
  };
}

/** A drive has to change by this much before anyone should plan around it. */
const NOTICEABLE_DRIVE_MINUTES = 5;

/** Leaving at exactly this minute, read between the two timed departures around it. Null outside the day's range. */
function homeOptionAt(options: readonly HomeOption[], minute: MinuteOfDay): HomeOption | null {
  const after = options.findIndex((option) => option.departure >= minute);
  const next = options[after];
  if (!next) return null;
  const previous = options[after - 1];
  if (next.departure === minute) return next;
  if (!previous) return null;
  const share = (minute - previous.departure) / (next.departure - previous.departure);
  const between = (key: 'driveMinutes' | 'congestion' | 'value') => previous[key] + (next[key] - previous[key]) * share;
  const driveMinutes = Math.round(between('driveMinutes'));
  return {
    departure: minute,
    homeArrival: minute + driveMinutes,
    driveMinutes,
    congestion: between('congestion'),
    trafficLight: trafficLightFor(between('congestion')),
    value: between('value'),
  };
}

/**
 * A handful of departure times spanning the whole afternoon, always including
 * the recommended one.
 *
 * It deliberately shows both sides. An earlier version only listed *later*
 * departures, which collapsed to a useless table on the days when the
 * recommendation is already last chair — every row saying "no extra skiing,
 * no extra driving". The question is not only "should I stay?" but "what does
 * this decision look like either way", and that needs the shape, not a tail.
 */
export function stayOrGoLadder(plan: SkiDayPlan, count = 5): ReturnOption[] {
  const recommended = plan.return;
  if (!recommended || plan.returnOptions.length === 0) return recommended ? [recommended] : [];

  const options = plan.returnOptions;
  if (options.length <= count) return options;

  const stride = (options.length - 1) / (count - 1);
  const picked = new Map<number, ReturnOption>();
  for (let i = 0; i < count; i += 1) {
    const option = options[Math.round(i * stride)];
    if (option) picked.set(option.departure, option);
  }
  picked.set(recommended.departure, recommended);

  return [...picked.values()].sort((a, b) => a.departure - b.departure);
}
