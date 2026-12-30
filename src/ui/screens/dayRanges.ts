import { addDays, type DateKey, dateRange, dayOfWeek, nextWeekday } from '@/domain/dates';

export interface DayRange {
  key: 'weekend' | 'week' | 'fortnight';
  label: string;
  dates: DateKey[];
}

/** The stretches of days a rider weighs up, none of them starting before tomorrow. */
export function rangesFrom(today: DateKey): DayRange[] {
  const saturday = nextWeekday(today, 6, false);
  const isWeekendNow = dayOfWeek(today) === 6 || dayOfWeek(today) === 0;
  return [
    { key: 'weekend', label: isWeekendNow ? 'Next weekend' : 'This weekend', dates: [saturday, addDays(saturday, 1)] },
    { key: 'week', label: 'Next 7 days', dates: dateRange(addDays(today, 1), 7) },
    { key: 'fortnight', label: 'Next 2 weeks', dates: dateRange(addDays(today, 1), 14) },
  ];
}
