import {
  DEFAULT_WEIGHTS,
  OPTIMIZER_CONFIG,
  type OptimizerConfig,
  type RiderPreferences,
  type ScoringWeights,
} from '@/config/weights';
import { WINDOW } from '@/config/windows';
import type { TravelCurve } from '@/domain/conditions';
import type { DepartureOption, HomeOption, ReturnOption, SnowClock, TimingIssue, TravelWindow } from '@/domain/plan';
import { clamp, formatDuration, minuteRange, overlapMinutes, type MinuteOfDay } from '@/domain/time';
import type { DayInputs } from './inputs';
import { createQualityIntegral, untrackedAt } from './snowClock';
import { tooMuchRoad } from './picks';
import { riskCeiling, scoreDay } from './scoring';
import { travelAt, trafficLightFor } from './travel';
import { windowAround } from './windows';

/**
 * The optimiser. This is the part that makes POW NOW a decision engine rather
 * than a dashboard.
 *
 * Morning and afternoon are not independent problems — leaving later can be
 * worth it if it buys you a better exit, and skiing longer is only worth it if
 * the drive home does not eat the gain. So we optimise the pair jointly over a
 * grid of (leave home, leave mountain) times and pick the best whole day.
 *
 * The objective is measured in *quality-weighted ski minutes*: one minute of
 * 100-quality skiing is worth 1.0, one minute of 60-quality skiing is worth
 * 0.6, and every other term (drive time, congestion, sleep, a late arrival
 * home, time spent waiting out traffic) is converted into the same currency by
 * config, not by magic numbers scattered through the code.
 */

export interface OptimizationResult {
  departure: DepartureOption | null;
  departureOptions: DepartureOption[];
  ret: ReturnOption | null;
  returnOptions: ReturnOption[];
  leaveWindow: TravelWindow | null;
  homeWindow: TravelWindow | null;
  /** Set when the day could not be timed: the sentence that says why. */
  unavailableReason: string | null;
  /** Which kind of "can't time it" — see `TimingIssue`. */
  timingIssue: TimingIssue | null;
}

export interface OptimizeOptions {
  preferences: RiderPreferences;
  weights?: ScoringWeights;
  config?: OptimizerConfig;
}

interface Candidate {
  departure: MinuteOfDay;
  arrival: MinuteOfDay;
  firstTurn: MinuteOfDay;
  driveOut: number;
  congestionOut: number;
  leaveMountain: MinuteOfDay;
  homeArrival: MinuteOfDay;
  driveBack: number;
  congestionBack: number;
  skiQualityMinutes: number;
  mountainMinutes: number;
  utility: number;
}

export function optimizeDay(
  inputs: DayInputs,
  clock: SnowClock,
  options: OptimizeOptions,
): OptimizationResult {
  const config = options.config ?? OPTIMIZER_CONFIG;
  const preferences = options.preferences;

  if (inputs.outbound.status !== 'ok') {
    return emptyResult(inputs.outbound.reason, 'no-route');
  }
  const outbound = inputs.outbound.data;
  const inbound = inputs.inbound.status === 'ok' ? inputs.inbound.data : null;
  if (!inbound) {
    return emptyResult(
      inputs.inbound.status === 'unavailable' ? inputs.inbound.reason : 'No return route data.',
      'no-route',
    );
  }

  const carToLift = carToLiftMinutes(inputs, config);
  // Today, a departure already behind us is no option, whatever the curve offers.
  const notBefore = inputs.horizonDays === 0 && inputs.now !== undefined ? inputs.now : null;
  const departureGrid = buildDepartureGrid(outbound, clock, preferences, config, notBefore);
  const returnGrid = buildReturnGrid(inbound, clock, config);
  if (departureGrid.length === 0 || returnGrid.length === 0) {
    return emptyResult('Not enough travel data to time this day.', 'no-timing');
  }

  const gridStart = departureGrid[0] as MinuteOfDay;
  const qualityBetween = createQualityIntegral(clock);
  const candidates: Candidate[] = [];

  // Being in the line before the ropes drop is only worth something if there
  // is actually powder behind them. Otherwise it's just a cold parking lot.
  const powderPull = clamp(untrackedAt(clock, clock.open) / 4, 0, 1) * 0.95;

  for (const departure of departureGrid) {
    const out = travelAt(outbound, departure);
    if (out.durationMinutes > preferences.maxDriveMinutes) continue;

    const arrival = departure + out.durationMinutes;
    const firstTurn = Math.max(arrival + carToLift, clock.open);
    if (firstTurn >= clock.close - config.minSkiMinutes) continue;

    const outCost =
      out.durationMinutes * config.driveMinutesPerQualityMinute * (1 + out.congestion * config.congestionPainMultiplier);
    const sleepValue =
      (departure - gridStart) * config.sleepValuePerMinute * (1 - preferences.sleepVsSend);

    const earlyMinutes = Math.max(0, clock.open - (arrival + carToLift));
    const lineValue =
      Math.min(earlyMinutes, config.firstTracksMaxMinutes) * config.firstTracksValuePerMinute * powderPull;
    const waitCost = earlyMinutes * config.preOpenWaitPerMinute;

    for (const leaveMountain of returnGrid) {
      const skiEnd = Math.min(leaveMountain, clock.close);
      if (skiEnd - firstTurn < config.minSkiMinutes) continue;

      const back = travelAt(inbound, leaveMountain);
      const homeArrival = leaveMountain + back.durationMinutes;
      const skiQualityMinutes = qualityBetween(firstTurn, skiEnd);
      const waitMinutes = Math.max(0, leaveMountain - clock.close);

      const utility =
        skiQualityMinutes +
        waitMinutes * config.apresValuePerMinute +
        sleepValue +
        lineValue -
        waitCost -
        outCost -
        homewardCost(back, homeArrival, preferences, config);

      candidates.push({
        departure,
        arrival,
        firstTurn,
        driveOut: out.durationMinutes,
        congestionOut: out.congestion,
        leaveMountain,
        homeArrival,
        driveBack: back.durationMinutes,
        congestionBack: back.congestion,
        skiQualityMinutes,
        mountainMinutes: skiEnd - firstTurn,
        utility,
      });
    }
  }

  if (candidates.length === 0) {
    return whyNoTiming(inputs, outbound, departureGrid, preferences);
  }

  const bestByUtility = candidates.reduce((top, candidate) =>
    candidate.utility > top.utility ? candidate : top,
  );

  // Best achievable day for each possible departure — the honest answer to
  // "what if I leave at 6?" is "then here's the best day you can still have".
  const bestPerDeparture = new Map<MinuteOfDay, Candidate>();
  for (const candidate of candidates) {
    const current = bestPerDeparture.get(candidate.departure);
    if (!current || candidate.utility > current.utility) bestPerDeparture.set(candidate.departure, candidate);
  }

  const weights = options.weights ?? DEFAULT_WEIGHTS;
  const primeStart = clock.prime?.start ?? clock.open;
  const primeEnd = clock.prime?.end ?? clock.close;

  const toReturn = (candidate: Candidate, reference: Candidate): ReturnOption => ({
    departure: Math.round(candidate.leaveMountain),
    homeArrival: Math.round(candidate.homeArrival),
    driveMinutes: Math.round(candidate.driveBack),
    congestion: Math.round(candidate.congestionBack * 100) / 100,
    mountainMinutes: Math.round(candidate.mountainMinutes),
    qualityMinutes: Math.round(candidate.skiQualityMinutes),
    score: 0,
    recommended: false,
    extraMountainMinutes: Math.round(candidate.mountainMinutes - reference.mountainMinutes),
    extraDriveMinutes: Math.round(candidate.driveBack - reference.driveBack),
    extraHomeDelayMinutes: Math.round(candidate.homeArrival - reference.homeArrival),
    trafficLight: trafficLightFor(candidate.congestionBack),
  });

  const roadRulesOut = (candidate: Candidate) => tooMuchRoad(candidate.mountainMinutes, candidate.driveOut + candidate.driveBack, preferences.sleepVsSend);

  const toDeparture = (candidate: Candidate): DepartureOption => ({
    departure: Math.round(candidate.departure),
    arrival: Math.round(candidate.arrival),
    firstTurn: Math.round(candidate.firstTurn),
    driveMinutes: Math.round(candidate.driveOut),
    congestion: Math.round(candidate.congestionOut * 100) / 100,
    primeCaptured: Math.round(
      overlapMinutes(candidate.firstTurn, Math.min(candidate.leaveMountain, clock.close), primeStart, primeEnd),
    ),
    qualityMinutes: Math.round(candidate.skiQualityMinutes),
    score: 0,
    recommended: false,
    notWorthIt: roadRulesOut(candidate),
    extraSleep: Math.round(candidate.departure - gridStart),
  });

  /*
   * `shown` is the published score (ceilings applied); `choose` is the same
   * score before them. A ceiling is flat, so under one every timing would tie
   * and the earliest would win by default. Timings are chosen on `choose` and
   * displayed with `shown`, so the table can never show a number the
   * headline doesn't.
   */
  const rate = (departure: DepartureOption, ret: ReturnOption): { shown: number; choose: number } => {
    const score = scoreDay({ inputs, clock, departure, ret, preferences, weights });
    // The one ceiling that moves with the clock: leave before the storm and it is gone. So it counts when
    // timings are compared, with a trace of the uncapped score to order the timings that share it.
    const travel = score.risks.find((risk) => risk.key === 'travel');
    const choose = travel ? Math.min(score.uncappedRaw, riskCeiling(travel)) + score.uncappedRaw / 1000 : score.uncappedRaw;
    return { shown: score.raw, choose };
  };
  const chooseScore = new Map<DepartureOption, number>();

  /*
   * Two-stage selection. The utility function ranks whole days on a continuous
   * scale; the published score is what the user actually sees. If those two
   * disagreed, the app would recommend 4:54 while showing a better number next
   * to 5:30 — so the utility search narrows the field and the score makes the
   * final call, and the two can never contradict each other on screen.
   */
  const departureOptions = [...bestPerDeparture.values()]
    .sort((a, b) => a.departure - b.departure)
    .map((candidate) => {
      const option = toDeparture(candidate);
      const { shown, choose } = rate(option, toReturn(candidate, bestByUtility));
      option.score = shown;
      chooseScore.set(option, choose);
      return option;
    });

  const bestDepartureOption = departureOptions.reduce((top, option) =>
    (chooseScore.get(option) ?? option.score) > (chooseScore.get(top) ?? top.score) ? option : top,
  );
  bestDepartureOption.recommended = true;

  const returnCandidates = candidates
    .filter((candidate) => Math.round(candidate.departure) === bestDepartureOption.departure)
    .sort((a, b) => a.leaveMountain - b.leaveMountain);
  // Going home early to beat the traffic is no good if it leaves a day that wasn't worth the drive up.
  const worthStayingFor = returnCandidates.filter((candidate) => roadRulesOut(candidate) === null);

  const bestReturnCandidate =
    (worthStayingFor.length > 0 ? worthStayingFor : returnCandidates).reduce<{ candidate: Candidate; score: number } | null>((top, candidate) => {
      const score = rate(bestDepartureOption, toReturn(candidate, candidate)).choose;
      return top === null || score > top.score ? { candidate, score } : top;
    }, null)?.candidate ?? (returnCandidates[0] as Candidate | undefined);

  if (!bestReturnCandidate) return whyNoTiming(inputs, outbound, departureGrid, preferences);
  bestDepartureOption.notWorthIt = roadRulesOut(bestReturnCandidate);

  const chooseReturn = new Map<ReturnOption, number>();
  const returnOptions = returnCandidates.map((candidate) => {
    const option = toReturn(candidate, bestReturnCandidate);
    const { shown, choose } = rate(bestDepartureOption, option);
    option.score = shown;
    chooseReturn.set(option, choose);
    option.recommended = candidate.leaveMountain === bestReturnCandidate.leaveMountain;
    return option;
  });

  const ret = returnOptions.find((option) => option.recommended) ?? returnOptions[0] ?? null;
  // A time to leave is only offered while the day it leaves is still worth the drive.
  const worthLeavingAt = departureOptions.filter((option) => option === bestDepartureOption || option.notWorthIt === null);
  return {
    departure: bestDepartureOption,
    departureOptions,
    ret,
    returnOptions,
    leaveWindow: windowAround(worthLeavingAt, bestDepartureOption, (option) => chooseScore.get(option) ?? option.score, (option) => option.departure < bestDepartureOption.departure),
    homeWindow: ret && windowAround(returnOptions, ret, (option) => chooseReturn.get(option) ?? option.score, (option) => option.mountainMinutes >= WINDOW.leastSkiMinutes && option.homeArrival <= Math.max(preferences.latestHomeArrival, ret.homeArrival)),
    unavailableReason: null,
    timingIssue: null,
  };
}

/** Parked to standing in line: this mountain's own figure where its lots are known, the general one elsewhere. */
export const carToLiftMinutes = (inputs: DayInputs, config: OptimizerConfig = OPTIMIZER_CONFIG): number =>
  (inputs.parking.status === 'ok' ? inputs.parking.data.pick?.toLiftMinutes : undefined) ?? config.baseToLiftMinutes;

/** What a drive home costs, in quality-weighted ski minutes: the driving, the traffic, and getting in late. */
const homewardCost = (
  back: { durationMinutes: number; congestion: number },
  homeArrival: MinuteOfDay,
  preferences: RiderPreferences,
  config: OptimizerConfig,
): number =>
  back.durationMinutes * config.driveMinutesPerQualityMinute * (1 + back.congestion * config.congestionPainMultiplier) +
  Math.max(0, homeArrival - preferences.latestHomeArrival) * config.lateHomePenaltyPerMinute;

/**
 * The drive home on its own terms, for someone already up there. `optimizeDay` times a whole trip from the
 * front door, so before noon its first way home is hours off; this starts at first chair and prices each
 * time by the same objective with the drive up left out.
 */
export function homewardOptions(
  inputs: DayInputs,
  clock: SnowClock,
  preferences: RiderPreferences,
  config: OptimizerConfig = OPTIMIZER_CONFIG,
): HomeOption[] {
  if (inputs.inbound.status !== 'ok' || inputs.inbound.data.samples.length === 0) return [];
  const inbound = inputs.inbound.data;
  const lastTimed = inbound.samples.at(-1)!.departure;
  const qualityBetween = createQualityIntegral(clock);
  return minuteRange(clock.open, Math.min(clock.close + config.maxWaitAfterLastChair, lastTimed), config.returnStepMinutes).map((departure) => {
    const back = travelAt(inbound, departure);
    const homeArrival = departure + back.durationMinutes;
    return {
      departure: Math.round(departure),
      homeArrival: Math.round(homeArrival),
      driveMinutes: Math.round(back.durationMinutes),
      congestion: Math.round(back.congestion * 100) / 100,
      trafficLight: trafficLightFor(back.congestion),
      value:
        qualityBetween(clock.open, Math.min(departure, clock.close)) -
        Math.max(0, departure - clock.close) * config.waitPastLastChairPerMinute -
        homewardCost(back, homeArrival, preferences, config),
    };
  });
}

function emptyResult(reason: string, timingIssue: TimingIssue): OptimizationResult {
  return {
    departure: null,
    departureOptions: [],
    ret: null,
    returnOptions: [],
    leaveWindow: null,
    homeWindow: null,
    unavailableReason: reason,
    timingIssue,
  };
}

/**
 * The route data came back fine and still no departure works. Say which of
 * the two real reasons it is, with the real drive time, rather than letting
 * it read as the route service being down:
 *  - every departure is a longer drive than the rider said they'd make; or
 *  - there is time to drive but not to ski: it's too late in the day (tonight,
 *    after the last departure that makes the lifts), or the day is too short.
 */
function whyNoTiming(
  inputs: DayInputs,
  outbound: TravelCurve,
  departureGrid: MinuteOfDay[],
  preferences: RiderPreferences,
): OptimizationResult {
  const drives = departureGrid.map((departure) => travelAt(outbound, departure).durationMinutes);
  const shortest = Math.min(...drives);
  const now = drives[0] ?? shortest;
  const mountain = inputs.mountain.shortName;
  if (shortest > preferences.maxDriveMinutes) {
    return emptyResult(
      `${mountain} is a ${formatDuration(shortest)} drive, longer than the ${formatDuration(preferences.maxDriveMinutes)} you said you'd make.`,
      'too-far',
    );
  }
  const isToday = inputs.horizonDays === 0;
  return emptyResult(
    isToday
      ? `Too late to ski ${mountain} today: you'd get there after the lifts are done. Right now it's a ${formatDuration(now)} drive.`
      : `No departure gets you to ${mountain} with enough time on snow before the lifts close.`,
    'too-late',
  );
}

function buildDepartureGrid(
  outbound: TravelCurve,
  clock: SnowClock,
  preferences: RiderPreferences,
  config: OptimizerConfig,
  notBefore: MinuteOfDay | null,
): MinuteOfDay[] {
  const samples = outbound.samples;
  if (samples.length === 0) return [];
  const earliestSample = samples[0]?.departure ?? 0;
  const latestSample = samples[samples.length - 1]?.departure ?? 0;
  const fastest = Math.min(...samples.map((sample) => sample.durationMinutes));

  // Past the curve's last departure: the only option left is leaving now.
  if (notBefore !== null && notBefore > latestSample) return [notBefore];

  // No point evaluating departures that land you before the lifts turn, nor
  // ones that leave less than a real ski day, nor (today) ones already past.
  const earliest = clamp(
    Math.max(preferences.earliestDeparture, earliestSample, clock.open - fastest - 150, notBefore ?? -Infinity),
    earliestSample,
    latestSample,
  );
  const latest = clamp(clock.close - config.minSkiMinutes - fastest, earliest, latestSample);
  return minuteRange(earliest, latest, config.departureStepMinutes);
}

function buildReturnGrid(
  inbound: TravelCurve,
  clock: SnowClock,
  config: OptimizerConfig,
): MinuteOfDay[] {
  const samples = inbound.samples;
  if (samples.length === 0) return [];
  const earliestSample = samples[0]?.departure ?? 0;
  const latestSample = samples[samples.length - 1]?.departure ?? 0;
  const earliest = clamp(clock.open + config.minSkiMinutes, earliestSample, latestSample);
  const latest = clamp(clock.close + config.maxWaitAfterLastChair, earliest, latestSample);
  return minuteRange(earliest, latest, config.returnStepMinutes);
}
