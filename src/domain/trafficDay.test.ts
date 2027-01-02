import { describe, expect, it } from 'vitest';
import { trafficDay } from './trafficDay';

const kinds = (...days: string[]) => days.map((day) => trafficDay(day).kind);

describe('what kind of traffic day it is', () => {
  it('an ordinary week', () => {
    expect(kinds('2027-01-26', '2027-01-29', '2027-01-30', '2027-01-31')).toEqual(['weekday', 'friday', 'saturday', 'sunday']);
  });

  it('a Monday-holiday weekend, from the Friday drive up to the Monday drive home', () => {
    // Presidents Day 2027 is February 15, MLK Day January 18.
    expect(kinds('2027-02-11', '2027-02-12', '2027-02-13', '2027-02-14', '2027-02-15', '2027-02-16')).toEqual([
      'weekday', 'getaway', 'holiday', 'holiday', 'holiday-return', 'weekday',
    ]);
    expect(trafficDay('2027-01-18')).toEqual({ kind: 'holiday-return', holiday: 'MLK weekend' });
  });

  it('Thanksgiving, quiet on the day and heavy home on both weekend days', () => {
    expect(kinds('2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29')).toEqual([
      'weekday', 'holiday-quiet', 'holiday', 'holiday-return', 'holiday-return',
    ]);
  });

  it('Christmas to the end of the New Year weekend', () => {
    // CDOT ran holiday express lanes December 19, 2025 to January 4, 2026.
    expect(kinds('2025-12-18', '2025-12-19', '2025-12-24', '2025-12-25', '2025-12-27', '2026-01-01', '2026-01-04', '2026-01-05')).toEqual([
      'weekday', 'getaway', 'holiday-quiet', 'holiday-quiet', 'holiday', 'holiday-midweek', 'holiday-return', 'weekday',
    ]);
    expect(kinds('2026-12-30', '2027-01-02', '2027-01-03')).toEqual(['holiday-midweek', 'holiday', 'holiday-return']);
    // A Monday New Year's Day ends the break itself.
    expect(kinds('2023-12-31', '2024-01-01', '2024-01-02')).toEqual(['holiday', 'holiday-return', 'weekday']);
  });
});
