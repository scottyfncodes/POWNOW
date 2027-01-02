import type { TravelOutlook } from './outlook';
import type { DayRisk } from './risk';
import type { WeatherAlert } from './alerts';
import type { CorridorReading, CorridorSource, EvidenceBasis } from './corridor';
import type { ElevationConditions, HourlyWeather, OperationsReport, RoadCondition, SnowHistory } from './conditions';
import type { DateKey } from './dates';
import type { GeoPoint, Mountain, Origin, PassProduct } from './mountain';
import type { MountainOperationalState, OffSeasonMessage } from './mountainStatus';
import type { ParkingInfo, ParkingRule } from './parking';
import type { TicketPrice } from './pricing';
import type { Availability, ConfidenceLevel, DisplayStatus, Provenance } from './provenance';
import type { SnowpackObservation } from './snowpack';
import type { MinuteOfDay, Minutes } from './time';

/**
 * One row of "what did this number actually come from". Built once per plan
 * so a single disclosure panel can list every input's honesty at a glance,
 * instead of the user having to trust one aggregate badge to speak for six
 * independent feeds that can each be live, stale, demo, or down on their own.
 */
/** The evidence a day can't be called without. */
export type NoCallCause = 'weather' | 'lift-report';

export interface DataSourceStatus {
  label: string;
  status: DisplayStatus;
  provider: string;
  fetchedAt?: string;
  /** Set only when `provider` needs a "this is third-party, not official" caveat. */
  attribution?: string;
  /** Where a human can check this themselves, when the source publishes one. */
  sourceUrl?: string;
}

/** ---- Snow clock -------------------------------------------------------- */

export interface SnowClockPoint {
  minute: MinuteOfDay;
  /** 0..100 how good the skiing is at this moment. */
  quality: number;
  /** Individual contributions, all 0..100, for explanation and testing. */
  factors: {
    freshness: number;
    surface: number;
    wind: number;
    visibility: number;
    crowding: number;
    access: number;
  };
  /** Untracked fresh snow still available, inches. */
  untrackedIn: number;
  label: string;
  /** True before first chair / after last chair. */
  closed: boolean;
}

export interface SnowWindow {
  start: MinuteOfDay;
  end: MinuteOfDay;
  peakMinute: MinuteOfDay;
  peakQuality: number;
  averageQuality: number;
}

export interface SnowClock {
  points: SnowClockPoint[];
  /**
   * The best contiguous stretch of the day, relative to the day's own peak.
   * This is a *timing* signal — "when is it best to be here" — and is named
   * even on a mediocre day so the optimiser and the "when to leave" UI always
   * have a window to aim for. It does NOT by itself mean the snow is good in
   * an absolute sense; see `SnowState` / `snowState` on `SkiDayPlan` for the
   * honest, absolute read on conditions. Never label this "PRIME SNOW" in the
   * UI without checking that absolute state first.
   */
  prime: SnowWindow | null;
  open: MinuteOfDay;
  close: MinuteOfDay;
  stepMinutes: Minutes;
}

/**
 * The honest, absolute read on snow conditions — distinct from `SnowClock.prime`,
 * which only ever describes the day's *best relative window* and is named even
 * on a bone-dry day. `SnowState` is what may actually be shown to a user as a
 * claim about the snow itself:
 *
 * - `prime`: real evidence supports genuinely strong ski-quality conditions.
 * - `building`: snow is falling now or meaningfully forecast, but not yet on
 *   the ground in a way that clears the bar for `prime`.
 * - `limited`: some snow is present (recent or currently on the ground) but
 *   coverage/quality falls short of `prime`.
 * - `none`: no meaningful current, recent, or incoming snow.
 * - `unavailable`: the weather feed itself is down — there isn't enough
 *   trustworthy data to make any snow-quality claim at all.
 */
export type SnowState = 'prime' | 'building' | 'limited' | 'none' | 'unavailable';

/** ---- Scoring ----------------------------------------------------------- */

export type ScoreFactorKey =
  | 'snow'
  | 'snowCycle'
  | 'snowTiming'
  | 'weather'
  | 'wind'
  | 'terrain'
  | 'operations'
  | 'travel'
  | 'traffic'
  | 'roads'
  | 'crowds'
  | 'usableTime'
  | 'ticket';

export interface ScoreFactor {
  key: ScoreFactorKey;
  label: string;
  /** 0..100 */
  value: number;
  weight: number;
  /** value * weight, before normalisation. */
  contribution: number;
  note: string;
  /** True when the factor fell back to a neutral prior because data was missing. */
  imputed: boolean;
}

export interface ScorePenalty {
  label: string;
  /** Raw points (0..100 scale) removed from the weighted average. */
  points: number;
}

export interface DayScore {
  /** 0..10, one decimal, the number on the card. */
  score: number;
  /** 0..100 internal resolution. */
  raw: number;
  /**
   * `raw` before the ceilings (limited terrain, serious risk). A ceiling is
   * flat, so every departure time under it would tie; the optimiser compares
   * timings on this, and the ranking breaks ties between capped days with it.
   * Never shown.
   */
  uncappedRaw: number;
  factors: ScoreFactor[];
  /** Deductions applied after weighting, kept visible rather than buried. */
  penalties: ScorePenalty[];
  confidence: ConfidenceLevel;
  /** Factors that most helped / hurt, strongest first. */
  strengths: ScoreFactor[];
  weaknesses: ScoreFactor[];
  /**
   * What could ruin the day, serious first (`engine/risks.ts`). A serious
   * risk also caps the score, and the cap is listed in `penalties`.
   */
  risks: DayRisk[];
}

/** ---- Departure / return optimisation ----------------------------------- */

export interface DepartureOption {
  departure: MinuteOfDay;
  arrival: MinuteOfDay;
  /** When you're actually clicked in (arrival + parking/boots). */
  firstTurn: MinuteOfDay;
  driveMinutes: Minutes;
  congestion: number;
  /** Minutes of the prime window you actually catch. */
  primeCaptured: Minutes;
  /** Quality-weighted minutes on snow — what we really optimise. */
  qualityMinutes: number;
  /** 0..100 for this departure alone. */
  score: number;
  /** True when this is the recommended departure. */
  recommended: boolean;
  /** Why leaving at this time leaves too little skiing for the drive, or null. */
  notWorthIt: string | null;
  /** Sleep cost relative to the earliest evaluated departure, minutes. */
  extraSleep: Minutes;
}

export interface ReturnOption {
  departure: MinuteOfDay;
  homeArrival: MinuteOfDay;
  driveMinutes: Minutes;
  congestion: number;
  /** Total minutes on the mountain if you leave at this time. */
  mountainMinutes: Minutes;
  /** Quality-weighted ski minutes gained by staying until this time. */
  qualityMinutes: number;
  score: number;
  recommended: boolean;
  /** Compared to the recommended option. */
  extraMountainMinutes: Minutes;
  extraDriveMinutes: Minutes;
  extraHomeDelayMinutes: Minutes;
  trafficLight: 'green' | 'yellow' | 'red';
}

/**
 * Leaving the mountain at one time, for a rider who is already on it: the drive up is behind them, so only
 * the skiing still to come and the drive home count.
 */
export interface HomeOption {
  departure: MinuteOfDay;
  homeArrival: MinuteOfDay;
  driveMinutes: Minutes;
  congestion: number;
  trafficLight: 'green' | 'yellow' | 'red';
  /** Quality-weighted ski minutes since the lifts opened, less what the drive home costs. For comparing times of one day only. */
  value: number;
}

/** When to go, as a stretch of time rather than a false exact minute (`engine/windows.ts`). */
export interface TravelWindow {
  from: MinuteOfDay;
  /** Equal to `from` when only one time will do. */
  to: MinuteOfDay;
  /**
   * The one thing worth knowing outside it. `slower`: going later (or earlier) means up to this many more minutes
   * driving. `quicker`: the plan sits in the rush because the skiing is worth it, and this is how to skip it.
   */
  note: { kind: 'slower'; side: 'before' | 'after'; at: null; minutes: Minutes } | { kind: 'quicker'; side: 'before' | 'after'; at: MinuteOfDay; minutes: Minutes } | null;
}

/** An estimated drive as the span it is likely to land in, rather than a false exact minute. */
export interface DriveRange {
  from: Minutes;
  to: Minutes;
}

export interface Tradeoff {
  text: string;
  /** True when this is a point in the alternative's favour. */
  better: boolean;
}

export interface TimelineEvent {
  kind: 'leave' | 'arrive' | 'lifts-late' | 'window' | 'fade' | 'last-chair' | 'head-home' | 'home';
  minute: MinuteOfDay;
  label: string;
  detail?: string;
  emphasis?: boolean;
}

/**
 * Why a day has no departure to recommend. These are different situations
 * and the rider deserves to know which one they're in: the route service
 * being down is a data problem; being too late for today, or further than
 * the drive they said they'd make, are real answers.
 */
export type TimingIssue = 'no-route' | 'too-late' | 'too-far' | 'no-timing';

/**
 * The rider can't have this day: they'd get there too late to ski, or it is
 * past the drive they said they'd make. The mountain may be having a great
 * one, but it is never a pick. A route feed that is down is not this: the
 * day may well be fine and only its drive is unknown.
 */
export const cannotMakeIt = (plan: Pick<SkiDayPlan, 'timingIssue'>): boolean =>
  plan.timingIssue === 'too-late' || plan.timingIssue === 'too-far';

/**
 * The coarse bucket a 0 to 10 score falls in: the colour of a map pin and a list score, and whether a day is worth
 * the drive at all. Never a second scoring system, just a bucket of the real score, shared so every surface agrees.
 */
export type ScoreTier = 'go' | 'mixed' | 'skip';

export const tierFor = (score: number): ScoreTier => (score >= 7.2 ? 'go' : score >= 4.8 ? 'mixed' : 'skip');

/** ---- The plan ---------------------------------------------------------- */

/** A road condition as an agency reported it. */
export interface RoadReport {
  agency: string;
  /** The report in plain words (`describeRoadReport`), never stronger than the agency's own. */
  text: string;
  condition: RoadCondition;
  /** When the agency last updated it, ISO 8601. */
  updatedAt: string;
  /** What the report does not cover, shown beside it. */
  scope: string | null;
  /** When POW NOW last fetched it from the agency, ISO 8601: the freshness a rider sees. */
  checkedAt: string | null;
  /** The agency's own public page, linked so a rider can check it there. */
  sourceUrl: string | null;
  /** The name of that page, for the link: "COtrip". */
  sourceName: string | null;
}

/** The provider id of the app's own route estimate: every ranking's default drive times. */
export const ROUTE_ESTIMATE_PROVIDER = 'route-estimate';

/**
 * What a plan's drive times rest on: `traffic` (a traffic source's own curve: live Google, or the demo
 * model), `estimate` (the app's own route estimate), or `none` (no drive data at all).
 */
export type TravelBasis = 'traffic' | 'estimate' | 'none';

/** One place the drive usually slows, at the hour this plan gets there. */
export interface SlowSpot {
  name: string;
  at: MinuteOfDay;
  minutes: Minutes;
  /** Whether the hours of this rush are published. The size of it is always POW NOW's estimate unless `size` says otherwise. */
  timing: EvidenceBasis;
  size: EvidenceBasis;
  sources: CorridorSource[];
}

/** One leg's highway evidence: the usual slow spots, and what the agency measures on it right now. */
export interface HighwayRead {
  slowSpots: SlowSpot[];
  reading: CorridorReading | null;
}

export interface SkiDayPlan {
  mountain: Mountain;
  origin: Origin;
  date: DateKey;
  isToday: boolean;
  score: DayScore;
  snowClock: SnowClock;
  /** The honest, absolute snow-quality claim for this plan — see `SnowState`. */
  snowState: SnowState;
  /** Snow that fell overnight and is still skiable, inches. `null` only when the weather feed itself failed. */
  freshSnowIn: number | null;
  /** Base-elevation conditions, when the weather feed succeeded. Never a guess. */
  baseConditions: ElevationConditions | null;
  /** Summit conditions. `null` whenever the provider couldn't resolve one — never copied from base. */
  peakConditions: ElevationConditions | null;
  /** The day's hourly forecast, for drawing the mountain in its own weather. `null` when the feed failed. */
  hourlyWeather: HourlyWeather[] | null;
  /** Five-day-back / five-day-forward snowfall, when a real source covers it. */
  snowHistory: SnowHistory | null;
  /** The weather model's own snow depth at the forecast point — an estimate, labeled as one. */
  modelSnowDepthIn: number | null;
  /** A measured snowpack reading at the nearest station, when one exists. Never derived from the model. */
  snowpack: SnowpackObservation | null;
  /** Real-world operational state, distinct from "the feed is unavailable." */
  operationalState: MountainOperationalState;
  /** Lift/terrain report, when the feed succeeded. `null` — never a guessed lift count — when it didn't. */
  operations: OperationsReport | null;
  /** Set only in the non-skiable states (see `NON_SKIABLE_STATES`) — a personality-forward line plus the real data behind it. */
  offSeasonMessage: OffSeasonMessage | null;
  /**
   * Why the engine won't put a number on this day, or `null` when it will.
   * Set when the evidence a call rests on is missing (no weather feed, or no
   * lift report in a shoulder month), so a neutral imputation never reads as
   * a confident verdict. The UI withholds the score while this is set.
   */
  noCall: string | null;
  /**
   * Which missing evidence `noCall` is about, so a summary of many days names
   * the right feed: `weather` (no forecast) or `lift-report` (no lift report
   * in a shoulder month). Null exactly when `noCall` is.
   */
  noCallCause: NoCallCause | null;
  /** Null when pricing was unavailable — never a guessed number. */
  ticket: TicketPrice | null;
  /**
   * The resort's own ticket page, shown even when `ticket` is null — "we
   * can't confirm the price" should never mean "and we won't tell you where
   * to look." Static per-resort data, not fetched, so it is present whenever
   * the resort is known regardless of whether the live price call succeeded.
   */
  ticketPurchaseUrl?: string;
  /** The rider's pass that covers this mountain on this date, when they told us they hold one. */
  passCoverage: PassProduct | null;
  /** What to know about using their pass here that day: a day count, or why it doesn't cover it. */
  passNote: string | null;
  /** That note decides the day (not covered, or a date to check), rather than being something to know. */
  passMatters: boolean;
  /** What a car arriving then has to do about parking that date, or null. */
  parkingRule: ParkingRule | null;
  /** Why the drive isn't worth it whatever the mountain is like: dangerous roads, or far more road than snow. */
  notWorthIt: string | null;
  /** Active official alerts, supplementary only — scoring never reads this. */
  alerts: WeatherAlert[];
  /** Parking rules/status for this mountain — see `domain/parking.ts`. Supplementary; scoring never reads this. */
  parking: Availability<ParkingInfo>;
  /** Per-feed honesty, for the "data sources" disclosure. */
  dataSources: DataSourceStatus[];
  departure: DepartureOption | null;
  /** Set exactly when `departure` is null: which kind of "can't time it" this is. */
  timingIssue: TimingIssue | null;
  /** The sentence that explains `timingIssue` to the rider, e.g. "Too late for today…". */
  timingNote: string | null;
  departureOptions: DepartureOption[];
  /** When to leave home. Null exactly when `departure` is. */
  leaveWindow: TravelWindow | null;
  return: ReturnOption | null;
  returnOptions: ReturnOption[];
  /** When to leave the mountain. Null exactly when `return` is. */
  homeWindow: TravelWindow | null;
  /** Leaving from the mountain itself, every few minutes from first chair on. Empty when the drive home cannot be timed. */
  homeOptions: HomeOption[];
  /** How long each drive could reasonably take. Null unless the drive is the app's own estimate. */
  driveRange: { outbound: DriveRange; return: DriveRange } | null;
  /** Real route distance — Google's reported figure when traffic is live, the pre-authored/estimated figure otherwise. `null` only when no route at all was resolved. */
  routeDistanceMiles: number | null;
  /** The corridor/road description for the route actually used, e.g. "I-70 west to Avon". */
  routeLabel: string | null;
  /** The two ends of that route: what a rider-requested live traffic check asks about. Coordinates only. */
  routeEnds: { origin: GeoPoint; destination: GeoPoint } | null;
  timeline: TimelineEvent[];
  /** Two or three lines of plain-language reasoning. */
  headline: string;
  verdict: string;
  reasons: string[];
  tradeoffs: Tradeoff[];
  provenance: Provenance;
  /** What the drive times rest on. A mountain never outranks another on a weaker basis. */
  travelBasis: TravelBasis;
  /** What is known about the modelled highway on each leg; null when the route uses none. */
  highway: { outbound: HighwayRead; return: HighwayRead } | null;
  /**
   * The primary route's road report, attributed to the agency that made it: a reported road
   * condition, kept apart from the drive estimate and from live traffic. Null with `roadReportNote`
   * saying why when there is none; both null when the route has no corridor to ask about.
   */
  roadReport: RoadReport | null;
  roadReportNote: string | null;
  /** How the drive looks each way at this plan's own times. */
  outlook: TravelOutlook;
  /** Human-readable notes about missing data that limited the call. */
  caveats: string[];
}

/** A day worth weighing against the pick, and what choosing it instead trades. */
export interface OtherPick {
  plan: SkiDayPlan;
  /** What it does better: both, when one mountain has the best snow and the easiest day. */
  kinds: readonly ('snow' | 'easiest')[];
  /** Its time on snow and its driving both ways, and each against the pick's (positive is more). */
  skiing: Minutes;
  driving: Minutes;
  moreSkiing: Minutes;
  moreDriving: Minutes;
}

export interface Recommendation {
  date: DateKey;
  origin: Origin;
  best: SkiDayPlan;
  alternatives: SkiDayPlan[];
  all: SkiDayPlan[];
  /** Why the winner beat the runner-up, in one or two lines. */
  comparison: string;
  /** Better snow and an easier day than the pick's, where either exists. */
  others: OtherPick[];
  /** Why nothing in reach is worth the drive that day, or null when something is. `best` is then only the least bad. */
  stayHome: string | null;
  generatedAt: string;
  usingDemoData: boolean;
  caveats: string[];
  /**
   * True when every mountain in the field is closed, preseason or otherwise
   * not skiable. `best` is then only the first of them, never a pick, and
   * the UI says so instead of presenting it as a recommendation.
   */
  noneOpen: boolean;
  /**
   * True when no mountain in the field is both open and callable: everything
   * is closed, not open yet, or has no lift report in a month when that can
   * mean it isn't open. Implies nothing should be presented as today's pick.
   * Always true when `noneOpen` is.
   */
  noneConfirmedOpen: boolean;
  /**
   * Set when mountains are open but the rider can't make a day of any of them
   * (`cannotMakeIt`): `too-late` when the clock rules any out (this afternoon,
   * for today), else `too-far`. `best` is then the first of them, never a pick.
   */
  cannotMake: 'too-late' | 'too-far' | null;
  /**
   * When `noneConfirmedOpen` but not `noneOpen`: why nothing could be called.
   * `weather` when any mountain that could be open has no forecast (so "not
   * confirmed open" would blame the lifts for a weather outage), else
   * `lift-report`. Null otherwise.
   */
  noCallCause: NoCallCause | null;
  /** When `noneConfirmedOpen`: the soonest announced opening day in the field, if any resort has announced one. */
  nextOpening: { mountainId: string; shortName: string; date: DateKey; status: 'confirmed' | 'projected' } | null;
}

export interface StayOrGoAdvice {
  /** The time the advice was computed for. */
  now: MinuteOfDay;
  verdict: 'go-now' | 'stay' | 'window-open';
  headline: string;
  detail: string;
  /** What the words about traffic rest on: a measurement of the road now, or the usual pattern. */
  basis: 'live' | 'estimate';
  /** Leave right now vs. the recommended later departure. */
  leaveNow: HomeOption | null;
  leaveLater: HomeOption | null;
  minutesToWait: Minutes;
}
