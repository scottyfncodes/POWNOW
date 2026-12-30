import { HEAD_HOME } from '@/config/headHome';
import type { EvidenceKind, OutlookSignal, OutlookState } from '@/domain/outlook';
import { formatClock, HOUR, minuteRange, type MinuteOfDay, type Minutes } from '@/domain/time';
import type { DayInputs } from './inputs';
import { legOutlook } from './outlook';
import { travelAt } from './travel';

/**
 * "I'm at the mountain. When should I leave?"
 *
 * Works from the day's inputs alone, so it needs no plan: whoever is asking is
 * already up there, however they got there. It reads the drive home from now to
 * the end of the evening and splits it into times worth leaving at and times
 * to avoid, because they are slow or because the outlook for them is a high
 * risk. A closed road, or an official warning not to travel, ends the question:
 * no time is suggested for either.
 */

/** One time to leave, and when that gets you home. */
export interface HomeTime {
  departure: MinuteOfDay;
  driveMinutes: Minutes;
  /** Earliest and latest arrival, to five minutes. */
  home: [MinuteOfDay, MinuteOfDay];
  /** Whether an agency is timing the road for this departure, or it is the usual pattern and the forecast. */
  basis: 'live' | 'typical';
}

export interface HomeOption {
  /** "By 1:45 PM", "After 6:15 PM". */
  when: string;
  time: HomeTime;
}

export interface AvoidWindow {
  /** The last good time before it, or null when it has already started. */
  from: MinuteOfDay | null;
  /** The first good time after it, or null when it runs past the evening. */
  until: MinuteOfDay | null;
  /** Leaving at the worst of it. */
  worst: HomeTime;
  /** What the worst costs over the quickest drive still to come, to five minutes. */
  extraMinutes: Minutes;
}

export type HeadHome =
  | { status: 'closed'; road: string; because: OutlookSignal }
  /** An agency says not to make this drive right now. */
  | { status: 'warned'; because: OutlookSignal }
  | { status: 'unknown'; concerns: OutlookSignal[] }
  | {
      status: 'answer';
      headline: string;
      detail: string;
      /** What `detail` rests on. */
      evidence: EvidenceKind;
      now: HomeTime;
      /** The time to aim for. Null when that is now, or when nothing left tonight is better. */
      best: HomeOption | null;
      /** The other time the headline offers. */
      other: HomeOption | null;
      avoid: AvoidWindow | null;
      /** Up to two later departures worth asking live traffic about. */
      later: MinuteOfDay[];
      concerns: OutlookSignal[];
    };

interface Candidate {
  time: HomeTime;
  state: OutlookState;
  because: OutlookSignal;
  signals: OutlookSignal[];
}

const isRisky = ({ state }: Candidate) => state === 'high' || state === 'avoid';

export function headHome(inputs: DayInputs, now: MinuteOfDay): HeadHome {
  const at: DayInputs = inputs.now === now ? inputs : { ...inputs, now };
  const road = inputs.drive?.closed.return;
  const closure = road ? legOutlook(at, 'return', null).because : null;
  if (road && closure) return { status: 'closed', road, because: closure };

  const { inbound } = inputs;
  if (inbound.status !== 'ok' || inbound.data.samples.length === 0) {
    return { status: 'unknown', concerns: concernsIn([legOutlook(at, 'return', { departure: now, driveMinutes: 0 }).signals]) };
  }

  const { stepMinutes, lastDepartureHour, slowMinutes, evenMinutes } = HEAD_HOME;
  const last = lastDepartureHour * HOUR;
  const first = Math.ceil((now + 1) / stepMinutes) * stepMinutes;
  const times = [now, ...(first <= last ? minuteRange(first, last, stepMinutes) : [])].map((departure): Candidate => {
    const driveMinutes = Math.round(travelAt(inbound.data, departure).durationMinutes);
    const { state, because, signals } = legOutlook(at, 'return', { departure, driveMinutes });
    const live = signals.some((signal) => signal.about === 'traffic' && signal.kind === 'live');
    return { time: homeTime(departure, driveMinutes, live, state !== 'favorable' && state !== 'unknown'), state, because, signals };
  });
  const leaveNow = times[0]!;
  if (leaveNow.state === 'avoid') return { status: 'warned', because: leaveNow.because };

  const quickest = Math.min(...times.map(({ time }) => time.driveMinutes));
  const bad = times.map((entry) => isRisky(entry) || entry.time.driveMinutes - quickest >= slowMinutes);
  const inAnHour = [60, 120].map((wait) => first + wait).filter((departure) => departure <= last);
  const concerns = concernsIn(times.map(({ signals }) => signals));
  const base = { status: 'answer', now: leaveNow.time, concerns } as const;
  // In a rush that is only slow, leaving now is still a choice: it is the hours after it that offer nothing.
  const inRush = bad[0] === true && !isRisky(leaveNow);
  if (inRush) bad[0] = false;
  const start = bad.indexOf(true);
  if (start === -1) {
    return {
      ...base,
      headline: "Leave when you're done.",
      detail: 'The drive home usually takes about the same whenever you go from here.',
      evidence: 'typical',
      best: null,
      other: null,
      avoid: null,
      later: inAnHour,
    };
  }

  const end = bad.indexOf(false, start);
  const before = start > 0 ? times[start - 1]! : null;
  const after = end === -1 ? null : times[end]!;
  const worst = times.slice(start, end === -1 ? undefined : end).reduce((top, entry) => {
    if (isRisky(entry) !== isRisky(top)) return isRisky(entry) ? entry : top;
    return entry.time.driveMinutes > top.time.driveMinutes ? entry : top;
  });
  const extraMinutes = Math.round((worst.time.driveMinutes - quickest) / 5) * 5;
  const avoid: AvoidWindow = { from: before?.time.departure ?? null, until: after?.time.departure ?? null, worst: worst.time, extraMinutes };
  // The road's own reason, as the list of concerns words it, so the page never says one thing two ways.
  const reasonOf = ({ because }: Candidate): { detail: string; evidence: EvidenceKind } => {
    const { text, kind } = concerns.find((concern) => concern.about === because.about && because.about !== 'alert') ?? because;
    return { detail: text, evidence: kind };
  };

  // What waiting buys may run out again: a storm behind the rush.
  const again = end === -1 ? -1 : bad.indexOf(true, end);
  const waiting = after && {
    when: again === -1 ? `After ${formatClock(after.time.departure)}` : again - 1 === end ? `At ${formatClock(after.time.departure)}` : clockSpan(after.time.departure, times[again - 1]!.time.departure),
    time: after.time,
  };

  const slower = waiting ? `In between, it's usually up to ${extraMinutes} minutes slower than the quickest drive left.` : `After that, it's usually up to ${extraMinutes} minutes slower for the rest of the evening.`;
  const sooner = waiting !== null && leaveNow.time.departure + leaveNow.time.driveMinutes < waiting.time.departure + waiting.time.driveMinutes;

  if (inRush && waiting) {
    const saved = leaveNow.time.driveMinutes - waiting.time.driveMinutes;
    const building = worst.time.driveMinutes - leaveNow.time.driveMinutes;
    const about = Math.max(5, Math.round(saved / 5) * 5);
    if (!isRisky(worst) && saved < slowMinutes && building < evenMinutes) {
      return {
        ...base,
        headline: "Leave when you're done.",
        detail: saved < 5 ? "It's the usual rush, and waiting it out saves next to nothing." : `It's the usual rush, but waiting until ${short(waiting.time.departure)} saves only about ${about} minutes in the car.`,
        evidence: 'typical',
        best: null,
        other: waiting,
        avoid: null,
        later: [waiting.time.departure],
      };
    }
    return {
      ...base,
      headline: sooner ? `Leave now or wait until ${short(waiting.time.departure)}.` : `Wait until ${short(waiting.time.departure)}.`,
      ...(isRisky(worst)
        ? reasonOf(worst)
        : {
            detail: saved < slowMinutes ? slower : sooner ? `Waiting saves about ${about} minutes in the car. Leaving now still gets you home sooner.` : `Leaving now means about ${about} more minutes in the car and gets you home no sooner.`,
            evidence: 'typical' as const,
          }),
      best: sooner && saved < slowMinutes ? null : waiting,
      other: sooner && saved < slowMinutes ? waiting : null,
      avoid,
      later: [waiting.time.departure],
    };
  }

  if (before) {
    const goNow = before === leaveNow;
    const early = goNow ? null : { when: `By ${formatClock(before.time.departure)}`, time: before.time };
    // Even drives go to the earlier one: it is home hours sooner.
    const waitIsBetter = waiting !== null && before.time.driveMinutes - waiting.time.driveMinutes > evenMinutes;
    const by = goNow ? 'Leave now' : `Leave by ${short(before.time.departure)}`;
    return {
      ...base,
      headline: waiting ? `${by} or wait until ${short(waiting.time.departure)}.` : `${by}.`,
      ...(isRisky(worst) ? reasonOf(worst) : { detail: slower, evidence: 'typical' as const }),
      best: waitIsBetter ? waiting : early,
      other: waitIsBetter ? early : waiting,
      avoid,
      later: [early, waiting].flatMap((option) => (option ? [option.time.departure] : [])),
    };
  }

  if (waiting) {
    // A jam costs hours, not safety, and the clock still favours sitting in it. That is said, not hidden.
    const onlySlow = leaveNow.because.about === 'traffic' && sooner;
    const { detail, evidence } = reasonOf(leaveNow);
    return {
      ...base,
      headline: `Wait until ${short(waiting.time.departure)}${onlySlow ? ' if you can' : ''}.`,
      detail: onlySlow ? `${detail} Leaving now would still get you home sooner.` : detail,
      evidence,
      best: waiting,
      other: null,
      avoid,
      later: [waiting.time.departure],
    };
  }

  return { ...base, headline: 'No easy time left tonight.', ...reasonOf(worst), best: null, other: null, avoid, later: inAnHour };
}

/** "1:50 to 2:30 PM", or both halves of the day when it crosses noon or midnight. */
export const clockSpan = (from: MinuteOfDay, to: MinuteOfDay): string => {
  const [start, end] = [formatClock(from), formatClock(to)];
  return `${start.slice(-2) === end.slice(-2) ? short(from) : start} to ${end}`;
};

/** "1:45": the half of the day is obvious to someone standing in it. */
const short = (minute: MinuteOfDay): string => formatClock(minute).replace(/\s?[AP]M$/, '');

function homeTime(departure: MinuteOfDay, driveMinutes: Minutes, live: boolean, concern: boolean): HomeTime {
  const { range } = HEAD_HOME;
  const { early, late } = live ? range.live : range.typical;
  const five = (minute: number) => Math.round(minute / 5) * 5;
  return {
    departure,
    driveMinutes,
    home: [five(departure + driveMinutes * (1 - early)), five(departure + driveMinutes * (1 + late + (concern ? range.concernLate : 0)))],
    basis: live ? 'live' : 'typical',
  };
}

const SEVERITY = { favorable: 0, unknown: 0, elevated: 1, high: 2, avoid: 3 } as const;

/**
 * Everything worth knowing about before the drive, each once, at its worst, the
 * soonest first among equals. Slow traffic is the answer itself, so it isn't repeated.
 */
function concernsIn(byTime: OutlookSignal[][]): OutlookSignal[] {
  const found = new Map<string, OutlookSignal>();
  for (const signal of byTime.flat()) {
    if (signal.about === 'traffic' || signal.state === null || SEVERITY[signal.state] === 0) continue;
    const key = signal.about === 'alert' ? signal.text : signal.about;
    const known = found.get(key);
    if (!known || SEVERITY[signal.state] > SEVERITY[known.state ?? 'unknown']) found.set(key, signal);
  }
  return [...found.values()];
}
