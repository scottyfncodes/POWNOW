import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '@/config/weights';
import { at } from '@/domain/time';
import {
  testAlert,
  testInputs,
  testMountain,
  testOperations,
  testRoadStatus,
  testWeather,
} from '@/test/fixtures';
import { verdictFor } from './explain';
import type { DayInputs } from './inputs';
import { optimizeDay } from './optimize';
import { assessRisks, windChillF } from './risks';
import { SERIOUS_RISK_CEILING, scoreDay } from './scoring';
import { buildSnowClock } from './snowClock';

const WINDOW: [number, number] = [at(9), at(15)];

function scoreFor(inputs: DayInputs) {
  const clock = buildSnowClock(inputs);
  const optimized = optimizeDay(inputs, clock, { preferences: DEFAULT_PREFERENCES });
  return scoreDay({ inputs, clock, departure: optimized.departure, ret: optimized.ret, preferences: DEFAULT_PREFERENCES });
}

/** A powder morning that scores well on its own merits. */
const powder = (extra: Parameters<typeof testWeather>[0] = {}) =>
  testWeather({ overnightSnowIn: 9, past5TotalIn: 18, windMph: 6, peakWindMph: 12, ...extra });

describe('the verdict never contradicts a serious risk', () => {
  it('lets a calm powder day score above the risk ceiling (so the cap below means something)', () => {
    const score = scoreFor(testInputs({ weather: powder() }));
    expect(score.risks).toEqual([]);
    expect(score.raw).toBeGreaterThan(SERIOUS_RISK_CEILING);
  });

  it('caps the same day at IT\'S A DAY. when the summit is blowing a gale, and names the cap', () => {
    const score = scoreFor(testInputs({ weather: powder({ peakWindMph: 58 }) }));
    expect(score.risks[0]).toMatchObject({ key: 'wind', severity: 'serious', source: 'forecast' });
    expect(score.raw).toBeLessThanOrEqual(SERIOUS_RISK_CEILING);
    expect(score.penalties.some((penalty) => /serious risk: severe wind/i.test(penalty.label))).toBe(true);
    expect(verdictFor(score.score, true)).toBe("IT'S A DAY.");
  });

  it('still plans the day properly under the cap, instead of every timing tying at the ceiling', () => {
    const plan = (inputs: DayInputs) => {
      const clock = buildSnowClock(inputs);
      return optimizeDay(inputs, clock, { preferences: DEFAULT_PREFERENCES });
    };
    // Same hourly weather; only the summit reading differs, so the best timing should not change.
    const calm = plan(testInputs({ weather: powder() }));
    const windy = plan(testInputs({ weather: powder({ peakWindMph: 58 }) }));
    expect(windy.departure?.departure).toBe(calm.departure?.departure);
    expect(windy.ret?.departure).toBe(calm.ret?.departure);
    // And the table never shows a number above the capped headline.
    for (const option of windy.departureOptions) expect(option.score).toBeLessThanOrEqual(SERIOUS_RISK_CEILING);
  });

  it('caps on a serious NWS warning even when the forecast wind looks fine', () => {
    const score = scoreFor(
      testInputs({ weather: powder(), alerts: [testAlert({ event: 'Blizzard Warning', headline: 'Blizzard Warning until 6 PM' })] }),
    );
    expect(score.risks[0]).toMatchObject({ key: 'alert', severity: 'serious', title: 'Blizzard Warning', source: 'NWS' });
    expect(score.raw).toBeLessThanOrEqual(SERIOUS_RISK_CEILING);
  });

  it('caps when today\'s lift report has a quarter of the lifts on hold', () => {
    const score = scoreFor(testInputs({ weather: powder(), operations: testOperations({ liftsHold: 6, liftsTotal: 20 }) }));
    expect(score.risks[0]).toMatchObject({ key: 'wind-holds', severity: 'serious', source: 'lift report' });
    expect(score.raw).toBeLessThanOrEqual(SERIOUS_RISK_CEILING);
  });

  it('shows a caution without moving the score past what its factor already does', () => {
    const plain = scoreFor(testInputs({ weather: powder() }));
    const chains = scoreFor(
      testInputs({ weather: powder(), primaryRoadStatus: testRoadStatus({ condition: 'snow-packed', tractionLawInEffect: true }) }),
    );
    expect(chains.risks).toEqual([expect.objectContaining({ key: 'roads', severity: 'caution', title: 'Traction law on the drive' })]);
    expect(chains.penalties.some((penalty) => /serious risk/i.test(penalty.label))).toBe(false);
    expect(chains.raw).toBeGreaterThan(SERIOUS_RISK_CEILING);
    expect(chains.raw).toBeLessThan(plain.raw);
  });
});

describe('assessRisks', () => {
  it('finds nothing on a quiet day', () => {
    expect(assessRisks(testInputs({ weather: testWeather() }), WINDOW)).toEqual([]);
  });

  it('reads the gust number, not the sustained number, into the warning', () => {
    const [risk] = assessRisks(testInputs({ weather: testWeather({ peakWindMph: 50 }) }), WINDOW);
    expect(risk?.detail).toMatch(/Summit wind 50 mph, gusts to \d+/);
    expect(risk?.detail).not.toMatch(/gusts to 50\b/);
  });

  it('calls strong but not severe wind a caution', () => {
    const [risk] = assessRisks(testInputs({ weather: testWeather({ peakWindMph: 38 }) }), WINDOW);
    expect(risk).toMatchObject({ key: 'wind', severity: 'caution' });
  });

  it('says nothing about wind when the weather feed is down, rather than guessing', () => {
    expect(assessRisks(testInputs({ weather: 'unavailable' }), WINDOW)).toEqual([]);
  });

  it('keeps the official wind warning and drops the forecast\'s own wind line', () => {
    const risks = assessRisks(
      testInputs({ weather: testWeather({ peakWindMph: 55 }), alerts: [testAlert({ event: 'High Wind Warning', headline: 'Gusts to 80 mph' })] }),
      WINDOW,
    );
    expect(risks.map((risk) => risk.key)).toEqual(['alert']);
  });

  it('treats a Winter Storm Warning as a caution, not a reason to skip a powder day', () => {
    const [risk] = assessRisks(testInputs({ alerts: [testAlert({ event: 'Winter Storm Warning', severity: 'severe' })] }), WINDOW);
    expect(risk).toMatchObject({ severity: 'caution', title: 'Winter Storm Warning' });
  });

  it('ignores advisories and statements', () => {
    expect(
      assessRisks(testInputs({ alerts: [testAlert({ event: 'Winter Weather Advisory', severity: 'moderate' })] }), WINDOW),
    ).toEqual([]);
  });

  it('only reads lift holds from today\'s report, never into a future day', () => {
    const ops = testOperations({ liftsHold: 8, liftsTotal: 20 });
    expect(assessRisks(testInputs({ operations: ops, horizonDays: 2 }), WINDOW)).toEqual([]);
  });

  it('only flags the upper-mountain delay beyond the mountain\'s normal late opening', () => {
    const mountain = testMountain();
    const normal = mountain.operations.upperMountainOpenOffset;
    expect(
      assessRisks(testInputs({ mountain, operations: testOperations({ upperMountainDelayMinutes: normal + 30 }) }), WINDOW),
    ).toEqual([]);
    expect(
      assessRisks(testInputs({ mountain, operations: testOperations({ upperMountainDelayMinutes: normal + 90 }) }), WINDOW)[0],
    ).toMatchObject({ key: 'upper-delay', severity: 'caution', detail: expect.stringMatching(/1h30 past scheduled/) });
  });

  it('puts serious risks ahead of cautions', () => {
    const risks = assessRisks(
      testInputs({
        weather: testWeather({ peakWindMph: 60 }),
        primaryRoadStatus: testRoadStatus({ condition: 'chains-required', tractionLawInEffect: true }),
      }),
      WINDOW,
    );
    expect(risks.map((risk) => risk.severity)).toEqual(['serious', 'caution']);
  });
});

describe('windChillF', () => {
  it('matches the NWS table', () => {
    expect(Math.round(windChillF(0, 30))).toBe(-26);
    expect(Math.round(windChillF(10, 20))).toBe(-9);
  });

  it('leaves warm or still air alone', () => {
    expect(windChillF(55, 30)).toBe(55);
    expect(windChillF(10, 2)).toBe(10);
  });
});

describe('the reasons never repeat the Watch out notice', () => {
  it('leaves the wind out of the reasons when the risk notice already names it', async () => {
    const { buildPlan } = await import('./plan');
    const plan = buildPlan(testInputs({ weather: powder({ peakWindMph: 58 }) }));
    expect(plan.score.risks.map((risk) => risk.key)).toContain('wind');
    expect(plan.reasons.some((reason) => /wind/i.test(reason))).toBe(false);
  });
});
