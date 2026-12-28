import { useMemo, useRef } from 'react';
import { addDays, type DateKey, formatDateLabel, fromDateKey, nextWeekday, weekdayShort } from '@/domain/dates';

export interface DayPickerProps {
  today: DateKey;
  /** The day being ranked: today by default, any day up to two months out. */
  date: DateKey;
  onChange: (date: DateKey) => void;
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
export function DayPicker({ today, date, onChange }: DayPickerProps) {
  const presets = useMemo(() => presetsFor(today), [today]);
  const custom = !presets.some((preset) => preset.date === date);
  const inputRef = useRef<HTMLInputElement | null>(null);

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
      <label className={`filterchip daypicker-other${custom ? ' is-active' : ''}`}>
        <span aria-hidden="true">{custom ? formatDateLabel(date) : 'Other'}</span>
        <input
          ref={inputRef}
          type="date"
          aria-label="Another day"
          min={today}
          max={addDays(today, 60)}
          value={custom ? date : ''}
          onClick={() => {
            // A desktop browser opens the calendar only from its own small icon, which this chip covers.
            try {
              inputRef.current?.showPicker?.();
            } catch {
              // Not allowed here: the field still takes a typed date.
            }
          }}
          onChange={(event) => {
            const value = event.target.value;
            if (value >= today && value <= addDays(today, 60)) onChange(value);
          }}
        />
      </label>
    </div>
  );
}
