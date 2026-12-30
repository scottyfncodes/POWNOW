import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTLOOK_CONFIG } from '@/config/outlook';
import type { WeatherAlert } from '@/domain/alerts';
import type { DriveHour } from '@/domain/driveWeather';
import type { OutlookSignal, OutlookState } from '@/domain/outlook';
import { ok, unavailable } from '@/domain/provenance';
import type { RoadStatus } from '@/domain/road';
import { at, HOUR, minuteRange } from '@/domain/time';
import { testAlert, testInputs, testRoadStatus, testTravel } from '@/test/fixtures';
import type { DayInputs, DriveInputs } from './inputs';
import { AVOID_TRAVEL_CEILING, inForceAt, legOutlook, travelOutlook } from './outlook';
import { buildPlan } from './plan';
import { assessRisks } from './risks';
import { SERIOUS_RISK_CEILING } from './scoring';

const NOW = Date.parse('2027-01-30T13:00:00Z');
beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

const calm: Omit<DriveHour, 'from'> = { snowfallIn: 0, gustMph: 12, visibilityMiles: 10 };
const day = (change: (from: number) => Partial<DriveHour> = () => ({})): DriveHour[] =>
  minuteRange(0, at(23), HOUR).map((from) => ({ from, ...calm, ...change(from) }));

const PASS = 'pass';
const provenance = { source: 'live', observation: 'forecast', confidence: 'high', provider: 'open-meteo', horizonDays: 0, fetchedAt: new Date(NOW).toISOString() } as const;

/** One stop, halfway along a 100 minute drive each way, with the weather and reports given. */
function inputs({ hours = day(), alerts = [], closed = {}, road = 'unavailable', congestion = 0.1, now = at(6), horizonDays = 0 }: {
  hours?: DriveHour[] | null;
  alerts?: WeatherAlert[];
  closed?: Partial<DriveInputs['closed']>;
  road?: RoadStatus | 'unavailable';
  congestion?: number;
  now?: number;
  horizonDays?: number;
} = {}): DayInputs {
  const stops = [{ id: PASS, name: 'Test Pass', share: 0.5 }];
  return {
    ...testInputs({
      weather: hours ? undefined : 'unavailable',
      alerts: [],
      horizonDays,
      outbound: testTravel({ direction: 'outbound', duration: () => 100, congestion: () => congestion }),
      inbound: testTravel({ direction: 'return', duration: () => 100, congestion: () => congestion }),
      primaryRoadStatus: road,
    }),
    now,
    date: '2027-01-30',
    isToday: horizonDays === 0,
    drive: {
      weather: hours ? ok({ [PASS]: hours }, provenance) : unavailable('open-meteo', 'down'),
      hours: hours ? { [PASS]: hours } : {},
      alerts: { [PASS]: alerts },
      legs: { outbound: { leg: null, stops }, return: { leg: null, stops } },
      closed: { outbound: null, return: null, ...closed },
    },
  };
}
const UP = { departure: at(6), driveMinutes: 100 };
const HOME = { departure: at(15), driveMinutes: 100 };
const read = (value: DayInputs) => travelOutlook(value, UP, HOME);
const during = (from: number, change: Partial<DriveHour>) => day((hour) => (hour === from ? change : {}));

describe('thresholds: each one decided at its own number, for the hour the rider passes', () => {
  const { snowPerHourIn, recentSnowIn, gustMph, visibilityMiles } = OUTLOOK_CONFIG;
  // Leaving at 6:00 and halfway along a 100 minute drive is 6:50.
  const cases: [string, Partial<DriveHour>, OutlookState][] = [
    ['a dusting', { snowfallIn: snowPerHourIn.elevated - 0.01 }, 'favorable'],
    ['steady snow', { snowfallIn: snowPerHourIn.elevated }, 'elevated'],
    ['an inch an hour', { snowfallIn: snowPerHourIn.high }, 'high'],
    ['a breeze', { gustMph: gustMph.elevated - 1 }, 'favorable'],
    ['strong gusts', { gustMph: gustMph.elevated }, 'elevated'],
    ['severe gusts', { gustMph: gustMph.high }, 'high'],
    ['light snow you can see through', { snowfallIn: 0.1, visibilityMiles: visibilityMiles.elevated + 0.1 }, 'favorable'],
    ['snow and poor visibility', { snowfallIn: 0.1, visibilityMiles: visibilityMiles.elevated }, 'elevated'],
    ['a flurry the model calls a whiteout', { snowfallIn: 0.1, visibilityMiles: visibilityMiles.high }, 'elevated'],
    ['a whiteout', { snowfallIn: snowPerHourIn.elevated, visibilityMiles: visibilityMiles.high }, 'high'],
    ['a dry pass the model puts in a cloud', { visibilityMiles: visibilityMiles.high }, 'favorable'],
  ];
  it.each(cases)('%s', (_, change, state) => {
    expect(legOutlook(inputs({ hours: during(at(6), change) }), 'outbound', UP).state).toBe(state);
  });

  it('snow already on the road counts after it stops, for three hours', () => {
    const fell = (from: number) => legOutlook(inputs({ hours: during(from, { snowfallIn: recentSnowIn.elevated + 0.5 }) }), 'outbound', UP).state;
    expect(fell(at(4))).toBe('elevated');
    expect(fell(at(3))).toBe('favorable');
  });

  it('the same storm later in the day is on the drive home and not the drive up', () => {
    const outlook = read(inputs({ hours: during(at(15), { snowfallIn: 1.2 }) }));
    expect(outlook.outbound.state).toBe('favorable');
    expect(outlook).toMatchObject({ state: 'high', governs: 'return', because: { kind: 'forecast', about: 'weather' } });
    expect(outlook.because.text).toBe('About 1.2" of snow an hour at Test Pass around 4:00 PM.');
  });
});

describe('what an outlook may rest on', () => {
  it('a quiet drive with a forecast for the road is favorable, and says forecast', () => {
    const outlook = read(inputs());
    expect(outlook).toMatchObject({ state: 'favorable', governs: 'both', because: { kind: 'forecast', source: 'Open-Meteo' } });
    expect(outlook.because.asOf).not.toBeNull();
  });

  it('a usual pattern alone is never favorable, however light', () => {
    expect(read(inputs({ hours: null }))).toMatchObject({ state: 'unknown', because: { kind: 'unavailable' } });
  });

  it('a usual pattern alone is elevated at most, says usually, and is tagged as a pattern', () => {
    const outlook = read(inputs({ hours: null, congestion: 1 }));
    expect(outlook).toMatchObject({ state: 'elevated', because: { kind: 'typical', asOf: null } });
    expect(outlook.because.text).toMatch(/^Usually/);
  });

  it('beyond the hourly road forecast it is not enough data, not favorable', () => {
    expect(read(inputs({ horizonDays: OUTLOOK_CONFIG.forecastDays })).state).toBe('favorable');
    const outlook = read(inputs({ horizonDays: OUTLOOK_CONFIG.forecastDays + 1 }));
    expect(outlook.state).toBe('unknown');
    expect(outlook.because.text).toMatch(/too far out/i);
  });

  it('no drive time is not enough data', () => {
    expect(travelOutlook(inputs(), null, null).state).toBe('unknown');
  });

  it('one direction with nothing to go on keeps the trip from reading favorable', () => {
    const morningOnly = day().filter((hour) => hour.from < at(12));
    expect(read(inputs({ hours: morningOnly }))).toMatchObject({ state: 'unknown', governs: 'return', outbound: { state: 'favorable' } });
  });

  it('never says safe, clear or open', () => {
    const states = [inputs(), inputs({ hours: null }), inputs({ road: testRoadStatus({ condition: 'clear', reported: true }) })].map(read);
    const said = states.flatMap((outlook) => [...outlook.outbound.signals, ...outlook.return.signals]).filter((signal: OutlookSignal) => signal.about !== 'roads');
    expect(said.map((signal) => signal.text).join(' ')).not.toMatch(/\b(safe|clear|open)\b/i);
  });
});

describe("this morning's road report", () => {
  const law = testRoadStatus({ condition: 'chains-required', tractionLawInEffect: true, reported: true, agency: 'CDOT' });

  it('speaks for the drive up now and not for the drive home this afternoon', () => {
    const outlook = read(inputs({ road: law }));
    expect(outlook.outbound).toMatchObject({ state: 'elevated', because: { about: 'roads', kind: 'live', source: 'CDOT' } });
    expect(outlook.return.signals.some((signal) => signal.about === 'roads')).toBe(false);
    expect(outlook.return.state).toBe('favorable');
  });

  it('a report too old to describe the road does not make a drive favorable', () => {
    const report = (hoursOld: number) => testRoadStatus({ condition: 'clear', reported: true, agency: 'CDOT', reportedAt: new Date(NOW - hoursOld * 3_600_000).toISOString() });
    expect(legOutlook(inputs({ hours: null, road: report(1) }), 'outbound', UP).state).toBe('favorable');
    expect(legOutlook(inputs({ hours: null, road: report(9) }), 'outbound', UP).state).toBe('unknown');
  });
});

describe('avoid travel takes an official closure or an official warning', () => {
  const closedRoad = testRoadStatus({ condition: 'closed', agency: 'CDOT' });

  it('a closed way up is avoid', () => {
    const leg = legOutlook(inputs({ road: closedRoad, closed: { outbound: 'I-70' } }), 'outbound', UP);
    expect(leg).toMatchObject({ state: 'avoid', because: { about: 'closure', kind: 'live' } });
    expect(leg.because.text).toBe('CDOT reports I-70 closed on the way up.');
  });

  it('closed both ways is said once', () => {
    const outlook = travelOutlook(inputs({ road: closedRoad, closed: { outbound: 'I-70', return: 'I-70' } }), null, null);
    expect(outlook).toMatchObject({ state: 'avoid', governs: 'both', because: { text: 'CDOT reports I-70 closed both ways.' } });
  });

  it('a closure on the way home is avoid now, and a high risk for a drive hours away', () => {
    const shut = (now: number) => legOutlook(inputs({ road: closedRoad, closed: { return: 'I-70' }, now }), 'return', HOME);
    expect(shut(at(14, 30)).state).toBe('avoid');
    expect(shut(at(6)).state).toBe('high');
    expect(shut(at(6)).because.text).toContain('may or may not reopen by 3:00 PM');
  });

  const alert = (event: string, advice?: 'against' | 'impossible') =>
    testAlert({ event, effective: '2027-01-30T05:00:00-07:00', expires: '2027-01-30T12:00:00-07:00', travel: advice && { advice, words: 'Travel is highly discouraged.' } });
  const forDrive = (value: WeatherAlert) => read(inputs({ alerts: [value] }));

  it('a warning that says not to travel is avoid, only while it is in force', () => {
    const outlook = forDrive(alert('Blizzard Warning', 'against'));
    expect(outlook).toMatchObject({ state: 'avoid', governs: 'outbound', return: { state: 'favorable' } });
    expect(outlook.because.text).toBe('Blizzard Warning at Test Pass: "Travel is highly discouraged."');
  });

  it('no other warning, and no forecast however bad, reaches avoid', () => {
    expect(forDrive(alert('Blizzard Warning')).state).toBe('high');
    expect(forDrive(alert('Winter Storm Warning', 'impossible')).state).toBe('high');
    expect(forDrive(alert('Winter Storm Warning')).state).toBe('elevated');
    expect(forDrive(alert('Winter Weather Advisory', 'against')).state).toBe('elevated');
    expect(forDrive(alert('Avalanche Warning', 'against')).state).toBe('favorable');
    expect(read(inputs({ hours: day(() => ({ snowfallIn: 5, gustMph: 110, visibilityMiles: 0 })) })).state).toBe('high');
  });

  it('compares a warning with the clock at the mountain', () => {
    const window = { effective: '2027-01-30T14:00:00-07:00', expires: '2027-01-31T02:00:00-07:00' };
    expect(inForceAt(window, '2027-01-30', at(13, 59))).toBe(false);
    expect(inForceAt(window, '2027-01-30', at(14))).toBe(true);
    expect(inForceAt(window, '2027-01-31', at(3))).toBe(false);
  });
});

describe('the score: capped by a bad drive, never charged for it twice', () => {
  const score = (value: DayInputs) => buildPlan(value).score;
  const storm = day(() => ({ snowfallIn: 1.5 }));

  it('elevated risk changes nothing, and there is no travel outlook factor', () => {
    const calmDay = score(inputs());
    const elevated = score(inputs({ hours: day(() => ({ gustMph: 50 })) }));
    expect(elevated.raw).toBe(calmDay.raw);
    expect(elevated.factors.map((factor) => factor.key)).toEqual(calmDay.factors.map((factor) => factor.key));
    expect(calmDay.factors.map((factor) => factor.key).join()).not.toMatch(/outlook/);
  });

  it('high risk caps at the ceiling every serious risk shares, and leaves the factors alone', () => {
    const calmDay = score(inputs());
    const high = score(inputs({ hours: storm }));
    expect(high.uncappedRaw).toBeCloseTo(calmDay.uncappedRaw, 5);
    expect(high.raw).toBeLessThanOrEqual(SERIOUS_RISK_CEILING);
    expect(high.risks.filter((risk) => risk.key === 'travel')).toHaveLength(1);
  });

  it('avoid travel ends below any day worth leaving for', () => {
    const plan = buildPlan(
      inputs({ alerts: [testAlert({ event: 'Blizzard Warning', effective: '2027-01-30T00:00:00-07:00', expires: '2027-01-31T00:00:00-07:00', travel: { advice: 'against', words: 'Do not attempt to travel.' } })] }),
    );
    expect(plan.score.raw).toBeLessThanOrEqual(AVOID_TRAVEL_CEILING);
  });

  it('two serious risks are one cap', () => {
    const value = inputs({ hours: storm });
    const windy = { ...value, alerts: ok([testAlert({ event: 'Blizzard Warning', severity: 'severe' })], provenance) };
    expect(assessRisks(windy, [at(9), at(15)], read(windy)).filter((risk) => risk.severity === 'serious').length).toBeGreaterThan(1);
    expect(score(windy).raw).toBeCloseTo(Math.min(SERIOUS_RISK_CEILING, score(windy).uncappedRaw), 0);
  });

  it('leaves before the storm shuts the way home, rather than taking the cap', () => {
    const plan = buildPlan(inputs({ hours: day((from) => (from >= at(14) ? { snowfallIn: 1.5 } : {})) }));
    expect(plan.return!.departure).toBeLessThan(at(14));
    expect(plan.outlook.return.state).not.toBe('high');
  });
});
