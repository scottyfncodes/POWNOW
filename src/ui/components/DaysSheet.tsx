import { useState } from 'react';
import { addDays, type DateKey } from '@/domain/dates';
import { Sheet } from '@/ui/components/Sheet';
import { type DayRange, rangesFrom } from '@/ui/screens/dayRanges';

export interface DaysSheetProps {
  today: DateKey;
  date: DateKey;
  onPickDate: (date: DateKey) => void;
  onCompare: (range: DayRange['key']) => void;
  onClose: () => void;
}

/** Any day the row of chips doesn't name, or several at once. */
export function DaysSheet({ today, date, onPickDate, onCompare, onClose }: DaysSheetProps) {
  const [draft, setDraft] = useState<string>(date);
  const last = addDays(today, 60);
  const valid = draft >= today && draft <= last;

  return (
    <Sheet title="Another day" onClose={onClose}>
      <form
        className="dayssheet-date"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) onPickDate(draft);
        }}
      >
        <label className="dayssheet-field">
          <span>Pick a date</span>
          <input type="date" min={today} max={last} value={draft} onChange={(event) => setDraft(event.target.value)} />
        </label>
        <button type="submit" className="button" disabled={!valid}>
          Show this day
        </button>
      </form>
      <section aria-labelledby="dayssheet-compare">
        <h3 id="dayssheet-compare" className="dayssheet-heading">
          Or compare several
        </h3>
        <p className="dayssheet-note">Which day to go, and where, side by side.</p>
        <div className="dayssheet-ranges">
          {rangesFrom(today).map((range) => (
            <button key={range.key} type="button" className="button button-quiet" onClick={() => onCompare(range.key)}>
              {range.label}
            </button>
          ))}
        </div>
      </section>
    </Sheet>
  );
}
