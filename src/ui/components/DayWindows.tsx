import type { DriveRange, SkiDayPlan, TravelWindow } from '@/domain/plan';
import { formatClock, formatDuration } from '@/domain/time';
import { clockSpan } from '@/engine/headHome';
import { EstimateTag, isEstimatedDrive } from './DriveSource';

/** "5:45 to 6:10 AM", or the one time when only one will do. */
export const windowLabel = ({ from, to }: TravelWindow): string => (from === to ? formatClock(from) : clockSpan(from, to));

const inWords = (minutes: number): string => (minutes < 90 ? `${minutes} minutes` : formatDuration(minutes));

/** What going outside the window costs, or how to skip the rush the plan sits in. Null when it makes no difference. */
export function windowNote({ note }: TravelWindow): string | null {
  if (!note) return null;
  if (note.kind === 'slower') return `${note.side === 'after' ? 'Later' : 'Earlier'} can add ${inWords(note.minutes)}.`;
  return `${note.side === 'before' ? 'Leave by' : 'Wait until'} ${formatClock(note.at)} to save about ${inWords(note.minutes)}.`;
}

/**
 * When to leave and when to head home, side by side and the same size: the way back is half the day's driving and
 * the half people forget. Lives inside the card's button, so it is spans all the way down.
 */
export function DayWindows({ plan }: { plan: SkiDayPlan }) {
  const { departure, return: back, leaveWindow, homeWindow } = plan;
  if (!departure || !back || !leaveWindow || !homeWindow) return null;
  const tag = isEstimatedDrive(plan) && <EstimateTag />;
  return (
    <span className="daywindows">
      <span className="daywindow">
        <span className="daywindow-key">Leave home</span>
        <span className="daywindow-time numeral">{windowLabel(leaveWindow)}</span>
        <span className="daywindow-drive numeral">
          <Drive minutes={departure.driveMinutes} range={plan.driveRange?.outbound} /> up{tag}
        </span>
        <Note window={leaveWindow} />
      </span>
      <span className="daywindow">
        <span className="daywindow-key">Head home</span>
        <span className="daywindow-time numeral">{windowLabel(homeWindow)}</span>
        <span className="daywindow-drive numeral">
          <Drive minutes={back.driveMinutes} range={plan.driveRange?.return} /> back{tag}
        </span>
        <Note window={homeWindow} />
      </span>
    </span>
  );
}

/** "1h20 to 1h45": an estimate is a span, and says it is one. A drive from a traffic source is its own number. */
export const rangeLabel = ({ from, to }: DriveRange): string => `${formatDuration(from)} to ${formatDuration(to)}`;

function Drive({ minutes, range }: { minutes: number; range: DriveRange | undefined }) {
  return <>{range ? rangeLabel(range) : formatDuration(minutes)}</>;
}

function Note({ window }: { window: TravelWindow }) {
  const note = windowNote(window);
  return note && <span className="daywindow-note">{note}</span>;
}
