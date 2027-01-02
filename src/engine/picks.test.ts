import { describe, expect, it } from 'vitest';
import { cannotMakeIt, type SkiDayPlan } from '@/domain/plan';
import { at } from '@/domain/time';
import { testInputs, testParking, testTravel, testWeather } from '@/test/fixtures';
import { buildPlan, driveRange } from './plan';
import { driveNotWorthIt, otherPicks, stayHomeReason, tooMuchRoad, tradeWords } from './picks';

const base = buildPlan(testInputs({ weather: testWeather({ overnightSnowIn: 2 }) }));

interface Shape { up?: number; back?: number; skiing?: number; score?: number; snow?: number; fresh?: number; state?: SkiDayPlan['outlook']['state'] }

/** The same real plan with the few numbers a comparison reads changed. */
function day(name: string, { up = 90, back = 100, skiing = 360, score = 7, snow = 50, fresh = 2, state = 'favorable' }: Shape = {}): SkiDayPlan {
  const outlook = { ...base.outlook, state, outbound: { ...base.outlook.outbound, state }, return: { ...base.outlook.return, state } };
  const departure = { ...base.departure!, driveMinutes: up };
  const home = { ...base.return!, driveMinutes: back, mountainMinutes: skiing };
  return {
    ...base,
    mountain: { ...base.mountain, id: name, name, shortName: name.toUpperCase() },
    departure,
    return: home,
    freshSnowIn: fresh,
    outlook,
    notWorthIt: driveNotWorthIt(departure, home, outlook, 0.6),
    score: { ...base.score, score, raw: score * 10, factors: base.score.factors.map((factor) => (factor.key === 'snow' ? { ...factor, value: snow, imputed: false } : factor)) },
  };
}

describe('the days either side of the pick', () => {
  it('names better snow and an easier day, with what each trades', () => {
    const best = day('best');
    const snowy = day('snowy', { up: 120, back: 130, fresh: 8, snow: 80 });
    const close = day('close', { up: 50, back: 55, skiing: 300, score: 6 });
    const picks = otherPicks(best, [best, snowy, close]);
    expect(picks.map(({ plan, kinds }) => [plan.mountain.name, kinds])).toEqual([['snowy', ['snow']], ['close', ['easiest']]]);
    expect(tradeWords(picks[0]!, best)).toBe('8.0" overnight against 2.0". 1h more driving.');
    expect(tradeWords(picks[1]!, best)).toBe('1h25 less driving, 1h less on snow.');
  });

  it('says it once when one mountain is both', () => {
    const best = day('best');
    const both = day('both', { up: 50, back: 50, fresh: 5, snow: 70, score: 6.9 });
    expect(otherPicks(best, [best, both])).toMatchObject([{ kinds: ['snow', 'easiest'] }]);
  });

  it('offers nothing that is not really different, worth going to, or calmer to drive', () => {
    const best = day('best');
    const same = day('same', { up: 85, back: 95, fresh: 2.4, snow: 53 });
    const poor = day('poor', { up: 30, back: 30, score: 4.2, fresh: 9, snow: 90 });
    const rough = day('rough', { up: 50, back: 50, state: 'high' });
    const short = day('short', { up: 30, back: 30, skiing: 100 });
    const faraway = day('faraway', { up: 200, back: 210, skiing: 300, fresh: 12, snow: 95 });
    expect(otherPicks(best, [best, same, poor, rough, short, faraway])).toEqual([]);
  });
});

describe('staying home', () => {
  it('is the answer when no day in reach is worth the drive', () => {
    const best = day('best', { score: 4.4 });
    expect(stayHomeReason(best, [best, day('other', { score: 3.9 })])).toBe('The best in reach is best at 4.4 out of 10: 3h10 of driving for 6h on snow.');
  });

  it('is not the answer while any one of them is', () => {
    const best = day('best', { score: 4.4 });
    expect(stayHomeReason(best, [best, day('good', { score: 6 })])).toBeNull();
  });

  it('counts a good mountain out when the day is mostly road, or the road is dangerous', () => {
    const long = day('long', { up: 200, back: 220, skiing: 200, score: 8 });
    expect(long.notWorthIt).toBe('7h of driving for 3h20 on snow.');
    expect(stayHomeReason(long, [long])).toMatch(/^The best in reach is long/);
    const storm = day('storm', { score: 8, state: 'avoid' });
    expect(stayHomeReason(storm, [storm])).toContain(storm.outlook.because.text);
  });

  it('lets a rider who sends it drive further for the same snow', () => {
    const { departure, return: home, outlook } = day('far', { up: 330, back: 330, skiing: 360 });
    expect(driveNotWorthIt(departure, home, outlook, 0.6)).not.toBeNull();
    expect(driveNotWorthIt(departure, home, outlook, 1)).toBeNull();
  });

  it('asks a short day to last at least as long as its drive, whoever is driving', () => {
    for (const sleepVsSend of [0, 0.6, 1]) {
      expect(tooMuchRoad(134, 198, sleepVsSend)).toBe('3h18 of driving for 2h14 on snow.');
      expect(tooMuchRoad(134, 130, sleepVsSend)).toBeNull();
    }
  });

  it('leaves a day nobody can make to the line that says so', () => {
    const late = { ...day('late', { score: 3 }), departure: null, return: null, timingIssue: 'too-late' as const };
    expect(cannotMakeIt(late)).toBe(true);
    expect(stayHomeReason(late, [late])).toBeNull();
  });
});

describe('an estimated drive as a span', () => {
  it('keeps the short end near an empty road and lets a rush run over', () => {
    expect(driveRange(150, 90)).toEqual({ from: 105, to: 180 });
  });

  it('is never narrower than the estimate can honestly be', () => {
    expect(driveRange(60, 60)).toEqual({ from: 60, to: 65 });
    expect(driveRange(10, null)).toEqual({ from: 10, to: 15 });
  });

  it("is only given for the app's own estimates", () => {
    const inputs = testInputs({ outbound: testTravel({ direction: 'outbound', duration: () => 90 }) });
    const plan = buildPlan(inputs);
    expect(plan.driveRange === null).toBe(plan.travelBasis !== 'estimate');
  });
});

describe('the walk from the car', () => {
  it("uses the mountain's own figure, so a shuttle lot means leaving earlier or skiing later", () => {
    const withLot = (toLiftMinutes: number) =>
      buildPlan(testInputs({ parking: testParking({ pick: { lot: 'the lot', toLiftMinutes, why: 'x' } }) })).departure!;
    const near = withLot(10);
    const far = withLot(45);
    expect(far.arrival).toBeLessThan(near.arrival);
    expect(far.firstTurn).toBeGreaterThanOrEqual(at(8));
    expect(far.firstTurn - far.arrival).toBeGreaterThanOrEqual(45);
  });
});
