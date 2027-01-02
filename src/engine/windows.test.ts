import { describe, expect, it } from 'vitest';
import { WINDOW } from '@/config/windows';
import { at, minuteRange, type MinuteOfDay } from '@/domain/time';
import { DEFAULT_PREFERENCES } from '@/config/weights';
import { testInputs, testTravel } from '@/test/fixtures';
import { buildPlan } from './plan';
import { windowAround } from './windows';

/** A day of departures every six minutes, with a drive and a worth for each. */
const options = (from: MinuteOfDay, to: MinuteOfDay, drive: (minute: MinuteOfDay) => number) => minuteRange(from, to, 6).map((departure) => ({ departure, driveMinutes: drive(departure) }));
const pick = <T extends { departure: number }>(list: T[], minute: number) => list.find((option) => option.departure === minute)!;
const always = () => true;

describe('a day in the plan', () => {
  it('never suggests waiting out the rush past the time the rider said to be home', () => {
    // Quick again only after 5:30 PM, which is home at 7:30 for a rider who wants to be home by 7.
    const inputs = testInputs({ inbound: testTravel({ direction: 'return', duration: (minute) => (minute < at(17, 30) ? 160 : 120) }) });
    const note = (latestHomeArrival: number) => buildPlan(inputs, { preferences: { ...DEFAULT_PREFERENCES, latestHomeArrival } }).homeWindow!.note;
    expect(note(at(21))).toMatchObject({ kind: 'quicker', side: 'after' });
    expect(note(at(19))).toBeNull();
  });
});

describe('the window around the best time', () => {
  it('spans the times that are the same day, on five-minute edges, and stops being generous at some point', () => {
    const list = options(at(5), at(9), () => 90);
    const window = windowAround(list, pick(list, at(6, 30)), () => 80, always);
    expect(window.from % 5).toBe(0);
    expect(window.to % 5).toBe(0);
    expect(window.from).toBeLessThanOrEqual(at(6, 30));
    expect(window.to).toBeGreaterThanOrEqual(at(6, 30));
    expect(window.to - window.from).toBeLessThanOrEqual(WINDOW.maxMinutes);
    expect(window.note).toBeNull();
  });

  it('ends before the rush, and says what leaving later costs', () => {
    const list = options(at(5), at(9), (minute) => (minute <= at(6) ? 90 : 90 + Math.min(40, minute - at(6))));
    const window = windowAround(list, pick(list, at(5, 48)), () => 80, always);
    expect(window.to).toBeLessThanOrEqual(at(6, 10));
    expect(window.note).toEqual({ kind: 'slower', side: 'after', at: null, minutes: 40 });
  });

  it('ends where the day gets worse, however quick the road', () => {
    const list = options(at(12), at(17), () => 90);
    const window = windowAround(list, pick(list, at(13)), ({ departure }) => (departure > at(13, 12) ? 60 : 80), always);
    expect(window.to).toBe(at(13, 10));
  });

  it('is one exact time when only one will do', () => {
    const list = options(at(6), at(9), () => 90);
    const window = windowAround(list, pick(list, at(6, 54)), ({ departure }) => (departure === at(6, 54) ? 80 : 60), always);
    expect(window).toMatchObject({ from: at(6, 54), to: at(6, 54) });
  });

  it('planned into the rush: says how to skip it, never by giving up the ski day', () => {
    const rush = (minute: MinuteOfDay) => (minute <= at(13) || minute >= at(18) ? 90 : 130);
    const list = options(at(10), at(18, 30), rush);
    const best = pick(list, at(16));
    expect(windowAround(list, best, () => 80, always).note).toEqual({ kind: 'quicker', side: 'after', at: at(18), minutes: 40 });
    expect(windowAround(list, best, () => 80, ({ departure }) => departure <= at(16)).note).toEqual({ kind: 'quicker', side: 'before', at: at(13), minutes: 40 });
    // Hours of the day given up for a few minutes of road is not a way out.
    const slight = options(at(10), at(18, 30), (minute) => (minute <= at(12) ? 90 : 112));
    expect(windowAround(slight, pick(slight, at(16, 30)), () => 80, always).note).toBeNull();
    expect(windowAround(list, best, () => 80, ({ departure }) => departure > at(13) && departure < at(18)).note).toBeNull();
  });
});
