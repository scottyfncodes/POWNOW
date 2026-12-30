import { describe, expect, it } from 'vitest';
import { at, type MinuteOfDay } from '@/domain/time';
import { errorOf, forecastsFor, quietDay, report, rushCalls, type Sample } from './corridorCheck';

const DAY = '2027-01-30';
const midnight = Date.parse(`${DAY}T07:00:00Z`);
const sample = (minute: MinuteOfDay, measured: number, pattern: number, more: Partial<Sample> = {}): Sample => ({
  stretch: 'C-470 to Vail', leg: 'outbound', atMs: midnight + minute * 60_000, date: DAY, minute, measured, emptyRoad: 80, pattern, closed: false, snow: false, ...more,
});
const looks = { tried: 4, failed: 1, noRoadReport: 0 };

describe('checking the highway times against what CDOT measured', () => {
  it('sizes the miss, keeps its direction, and says nothing about nothing', () => {
    expect(errorOf([{ said: 90, measured: 100 }, { said: 104, measured: 100 }, { said: 100, measured: 130 }])).toEqual({ checks: 3, off: 44 / 3, bias: -12, worst: 30, close: 2 / 3 });
    expect(errorOf([])).toBeNull();
  });

  it('forecasts from the earlier measurement as the app does, fading into the usual pattern', () => {
    // At 7:00 the road runs 18 over the pattern. Thirty minutes ahead two thirds of that is still expected, sixty ahead a third.
    const samples = [sample(at(7), 118, 100), sample(at(7, 30), 120, 105), sample(at(8), 112, 100)];
    expect(forecastsFor(samples, 30).map(({ forecast, sameAsThen }) => [forecast, sameAsThen])).toEqual([[117, 118], [110, 120]]);
    expect(forecastsFor(samples, 60).map(({ forecast }) => forecast)).toEqual([106]);
  });

  it('never compares two stretches, or the two directions, with each other', () => {
    const samples = [sample(at(7), 118, 100), sample(at(7, 30), 60, 60, { stretch: 'US 40/Empire to Vail' }), sample(at(7, 30), 90, 90, { leg: 'return' })];
    expect(forecastsFor(samples, 30)).toEqual([]);
  });

  it('scores the rush hours: came, came unexpected, never came', () => {
    const calls = rushCalls([sample(at(7), 100, 100), sample(at(9, 10), 95, 82), sample(at(9, 40), 95, 82), sample(at(11), 81, 95, { leg: 'return' }), sample(at(13), 81, 80)]);
    expect(calls).toMatchObject({ hit: 1, missed: 2, falseAlarm: 1, quiet: 1 });
    expect(calls.missedHours).toEqual({ outbound: [at(9)], return: [] });
    expect(calls.falseHours).toEqual({ outbound: [], return: [at(11)] });
  });

  it('reports only its own error, with each kind of number named', () => {
    const text = report([sample(at(7), 137, 100), sample(at(7, 30), 143, 105, { snow: true })], looks);
    expect(text).toMatch(/Usual pattern \| Estimate \| 2 \|/);
    expect(text).toMatch(/30 min ahead \| Forecast \| 1 \|/);
    expect(text).toMatch(/Snow or a traction law reported \| 1 \|/);
    expect(text).toContain('3 of 4 looks answered');
    // CDOT's own numbers and stretch names stay out: its terms on republishing are not settled.
    expect(text).not.toMatch(/\b1(37|43)\b|C-470/);
  });

  it('with nothing measured, claims nothing', () => {
    expect(report([], { tried: 3, failed: 3, noRoadReport: 0 })).toContain('Nothing was checked');
  });

  it('skips ordinary weekdays and runs on ski weekends and holidays', () => {
    const noon = (day: string) => Date.parse(`${day}T19:00:00Z`);
    expect(quietDay(noon('2027-01-26'))).toBe(true);
    for (const busy of ['2026-12-31', '2027-01-15', '2027-01-30', '2027-01-31', '2027-02-15']) expect(quietDay(noon(busy)), busy).toBe(false);
  });
});
