import { addDays, type DateKey, dayOfWeek, fromDateKey, toDateKey } from './dates';

/**
 * What kind of traffic day a date is. Ski traffic follows the whole holiday
 * weekend, not the holiday: the Friday drive up, the days in between and the
 * drive home each have their own shape.
 */
export type TrafficDayKind =
  | 'weekday'
  | 'friday'
  | 'saturday'
  | 'sunday'
  /** The day a holiday crowd drives up: the Friday before a long weekend. */
  | 'getaway'
  /** Inside a holiday period, neither the drive up nor the drive home. */
  | 'holiday'
  /** A Monday to Friday inside the Christmas break: ski days, and the roads home ran far lighter than on its weekend. */
  | 'holiday-midweek'
  /** The day a holiday crowd drives home: Presidents Monday, the Sunday after New Year. */
  | 'holiday-return'
  /** Christmas Eve, Christmas Day, Thanksgiving Day: published counts drop well below the days around them. */
  | 'holiday-quiet';

export interface TrafficDay {
  kind: TrafficDayKind;
  /** The holiday period the day belongs to, "Presidents Day weekend", or null on an ordinary day. */
  holiday: string | null;
}

const FRIDAY = 5;
const MONDAY = 1;

/** The nth `weekday` of a month, as a date key. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): DateKey {
  const first = toDateKey(new Date(year, month - 1, 1));
  return addDays(first, ((weekday - dayOfWeek(first) + 7) % 7) + (nth - 1) * 7);
}

/** Friday to Monday around a Monday holiday. */
function longWeekend(key: DateKey, monday: DateKey, holiday: string): TrafficDay | null {
  if (key < addDays(monday, -3) || key > monday) return null;
  if (key === monday) return { kind: 'holiday-return', holiday };
  return { kind: key === addDays(monday, -3) ? 'getaway' : 'holiday', holiday };
}

/** Wednesday to Sunday. The counts put the heavy eastbound days on both Saturday and Sunday. */
function thanksgiving(key: DateKey): TrafficDay | null {
  const thursday = nthWeekday(fromDateKey(key).getFullYear(), 11, 4, 4);
  const holiday = 'Thanksgiving weekend';
  if (key === thursday) return { kind: 'holiday-quiet', holiday };
  if (key === addDays(thursday, 1)) return { kind: 'holiday', holiday };
  if (key === addDays(thursday, 2) || key === addDays(thursday, 3)) return { kind: 'holiday-return', holiday };
  return null;
}

/** From the last Friday before Christmas Eve to the end of the New Year weekend. */
function christmas(key: DateKey): TrafficDay | null {
  const date = fromDateKey(key);
  const winter = date.getMonth() === 0 ? date.getFullYear() - 1 : date.getFullYear();
  const eve = `${winter}-12-24`;
  const newYear = `${winter + 1}-01-01`;
  const getaway = addDays(eve, -(((dayOfWeek(eve) - FRIDAY + 7) % 7) || 7));
  // New Year's Day on a Monday or Tuesday ends the break itself; otherwise the crowd stays for the weekend after it.
  const last = [MONDAY, 2].includes(dayOfWeek(newYear)) ? newYear : addDays(newYear, (7 - dayOfWeek(newYear)) % 7);
  if (key < getaway || key > last) return null;
  const holiday = 'Christmas and New Year';
  if (key === getaway) return { kind: 'getaway', holiday };
  if (key === last) return { kind: 'holiday-return', holiday };
  if (key === eve || key === addDays(eve, 1)) return { kind: 'holiday-quiet', holiday };
  return { kind: [0, 6].includes(dayOfWeek(key)) ? 'holiday' : 'holiday-midweek', holiday };
}

export function trafficDay(key: DateKey): TrafficDay {
  const year = fromDateKey(key).getFullYear();
  const holiday =
    longWeekend(key, nthWeekday(year, 1, MONDAY, 3), 'MLK weekend') ??
    longWeekend(key, nthWeekday(year, 2, MONDAY, 3), 'Presidents Day weekend') ??
    thanksgiving(key) ??
    christmas(key);
  if (holiday) return holiday;
  const day = dayOfWeek(key);
  return { kind: day === 6 ? 'saturday' : day === 0 ? 'sunday' : day === FRIDAY ? 'friday' : 'weekday', holiday: null };
}
