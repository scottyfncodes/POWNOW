import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '@/config/weights';
import { MOUNTAINS } from '@/data/mountains';
import { findOrigin } from '@/data/origins';
import { cannotMakeIt } from '@/domain/plan';
import { at } from '@/domain/time';
import { createDemoRegistry } from '@/providers/demo';
import { planShareText } from '@/lib/share';
import { planTier } from '@/ui/scoreTier';
import { comparisonFor } from './explain';
import { recommend } from './plan';

/**
 * However good a mountain is, a day the rider can't have is never the answer.
 * At 3 PM the page used to lead with "BEST: MONARCH 7.4, WORTH IT."
 */
const TODAY = '2026-12-29';
const rank = (now: number, { registry = createDemoRegistry(), preferences = {} } = {}) =>
  recommend(registry, {
    mountains: MOUNTAINS,
    origin: findOrigin('denver'),
    date: TODAY,
    today: TODAY,
    now,
    preferences: { ...DEFAULT_PREFERENCES, ...preferences },
  });

describe('a day the rider cannot have', () => {
  it('is not one in the morning', async () => {
    const morning = await rank(at(5, 0));
    expect(morning.cannotMake).toBeNull();
    expect(planTier(morning.best)).not.toBeNull();
  });

  it.each([at(15, 0), at(21, 0)])('says today is over once no mountain can be reached in time (minute %i)', async (now) => {
    const late = await rank(now);
    expect(late.cannotMake).toBe('too-late');
    expect(late.comparison).toMatch(/^Too late to ski today\./);
    for (const plan of late.all.filter(cannotMakeIt)) {
      expect(plan.verdict).toMatch(/^TOO (LATE TODAY|FAR)\.$/);
      expect(planTier(plan)).toBeNull();
      expect(planShareText(plan)).not.toMatch(/\/10/);
    }
  });

  it('blames the drive, not the clock, when every mountain is past it', async () => {
    const homebody = await rank(at(5, 0), { preferences: { maxDriveMinutes: 15 } });
    expect(homebody.cannotMake).toBe('too-far');
    expect(homebody.comparison).toMatch(/you said you'd drive/);
  });

  it('is not claimed when only the route service is down', async () => {
    const blind = await rank(at(15, 0), { registry: createDemoRegistry({ traffic: { failFor: () => true } }) });
    expect(blind.cannotMake).toBeNull();
  });
});

describe('why the winner won', () => {
  it('never calls a tie the difference between a good day and a great one', async () => {
    const { all } = await rank(at(5, 0));
    const [first, second] = all as [(typeof all)[0], (typeof all)[0]];
    const scored = (plan: typeof first, score: number) => ({ ...plan, score: { ...plan.score, score } });
    const tie = comparisonFor(scored(first, 8.1), scored(second, 8.1));
    const gap = comparisonFor(scored(first, 8.4), scored(second, 7.2));
    for (const line of [tie, gap]) expect(line).not.toMatch(/great one/);
    expect(tie).not.toMatch(/8\.1 to 8\.1/);
  });
});
