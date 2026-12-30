import { useMemo } from 'react';
import { addDays, type DateKey, formatDateLabel, fromDateKey, nextWeekday, weekdayShort } from '@/domain/dates';

export interface DayPickerProps {
  today: DateKey;
  /** The day being ranked: today by default, any day up to two months out. */
  date: DateKey;
  onChange: (date: DateKey) => void;
  /** Any other date, or several compared. */
  onOther: () => void;
}

/** Today, tomorrow and the weekend, without naming the same day twice. */
function presetsFor(today: DateKey): { date: DateKey; label: string }[] {
  const tomorrow = addDays(today, 1);
  const weekend = [nextWeekday(today, 6, true), nextWeekday(today, 0, true)]
    .sort()
    .filter((date) => date !== today && date !== tomorrow)
    .map((date) => ({ date, label: `${weekdayShort(date)} ${fromDateKey(date).getDate()}` }));
  return [{ date: today, label: 'Today' }, { date: tomorrow, label: 'Tomorrow' }, ...weekend];
}

/** Which day to rank, in one row: the days people ask about, then any other. */
export function DayPicker({ today, date, onChange, onOther }: DayPickerProps) {
  const presets = useMemo(() => presetsFor(today), [today]);
  const custom = !presets.some((preset) => preset.date === date);

  return (
    <div className="daypicker scroll-x" role="group" aria-label="Which day">
      {presets.map((preset) => (
        <button
          key={preset.date}
          type="button"
          className={`filterchip${preset.date === date ? ' is-active' : ''}`}
          aria-pressed={preset.date === date}
          onClick={() => onChange(preset.date)}
        >
          {preset.label}
        </button>
      ))}
      <button type="button" className={`filterchip${custom ? ' is-active' : ''}`} onClick={onOther} aria-haspopup="dialog">
        {custom ? formatDateLabel(date) : 'Other'}
        <span className="visually-hidden">{custom ? ', choose another day' : ' day, or compare several'}</span>
      </button>
    </div>
  );
}
