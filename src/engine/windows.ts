import { WINDOW } from '@/config/windows';
import type { TravelWindow } from '@/domain/plan';
import type { MinuteOfDay, Minutes } from '@/domain/time';

interface Timed {
  departure: MinuteOfDay;
  driveMinutes: Minutes;
}

const five = (minutes: number): number => Math.round(minutes / 5) * 5;

/**
 * The stretch of departures around the recommended one that make the same good day, and the one thing worth knowing
 * about the times outside it: what missing it costs, or, when the best ski day puts the drive in the rush anyway,
 * how to get out of it. `options` are in time order; `worth` is the score each was chosen on.
 *
 * `wouldDo` says which other times are still a day anyone would have, for dodging a rush the plan sits in.
 */
export function windowAround<T extends Timed>(options: readonly T[], best: T, worth: (option: T) => number, wouldDo: (option: T) => boolean): TravelWindow {
  const at = options.indexOf(best);
  const same = (option: T) => worth(best) - worth(option) <= WINDOW.worthPoints && option.driveMinutes - best.driveMinutes <= WINDOW.slowerMinutes;
  const [near, far] = [best.departure - WINDOW.maxMinutes / 2, best.departure + WINDOW.maxMinutes / 2];
  let first = at;
  while (first > 0 && options[first - 1]!.departure >= near && same(options[first - 1]!)) first -= 1;
  let last = at;
  while (last < options.length - 1 && options[last + 1]!.departure <= far && same(options[last + 1]!)) last += 1;

  // Five-minute edges read as advice; six-minute grid steps read as noise. Never earlier than a time that was looked at.
  const from = Math.max(Math.floor(options[first]!.departure / 5) * 5, options[0]!.departure);
  const to = Math.floor(options[last]!.departure / 5) * 5;
  const span = to - from >= WINDOW.minMinutes ? { from, to } : { from: best.departure, to: best.departure };
  return { ...span, note: noteFor(options, best, first, last, wouldDo) };
}

function noteFor<T extends Timed>(options: readonly T[], best: T, first: number, last: number, wouldDo: (option: T) => boolean): TravelWindow['note'] {
  // Planned into the rush: the nearest way out that saves most of what there is to save.
  const elsewhere = options.filter(
    (option, index) =>
      (index < first || index > last) &&
      wouldDo(option) &&
      Math.abs(option.departure - best.departure) <= (best.driveMinutes - option.driveMinutes) * WINDOW.movedPerMinuteSaved,
  );
  const most = Math.max(0, ...elsewhere.map((option) => best.driveMinutes - option.driveMinutes));
  if (most >= WINDOW.worthMovingMinutes) {
    const out = elsewhere
      .filter((option) => best.driveMinutes - option.driveMinutes >= Math.max(WINDOW.worthMovingMinutes, most * 0.75))
      .reduce((a, b) => (Math.abs(b.departure - best.departure) < Math.abs(a.departure - best.departure) ? b : a));
    const before = out.departure < best.departure;
    return { kind: 'quicker', side: before ? 'before' : 'after', at: (before ? Math.floor : Math.ceil)(out.departure / 5) * 5, minutes: five(best.driveMinutes - out.driveMinutes) };
  }

  const costOf = (side: readonly T[]) => Math.max(0, ...side.map((option) => option.driveMinutes - best.driveMinutes));
  const end = options[last]!;
  const start = options[first]!;
  const after = costOf(options.filter((option, index) => index > last && option.departure <= end.departure + WINDOW.lookMinutes));
  if (after >= WINDOW.slowMinutes) return { kind: 'slower', side: 'after', at: null, minutes: five(after) };
  const before = costOf(options.filter((option, index) => index < first && option.departure >= start.departure - WINDOW.lookMinutes));
  if (before >= WINDOW.slowMinutes) return { kind: 'slower', side: 'before', at: null, minutes: five(before) };
  return null;
}
