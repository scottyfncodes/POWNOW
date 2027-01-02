import { describe, expect, it } from 'vitest';
import { HOLDABLE_PASSES, PASS_LABELS, type PassProduct } from '@/domain/mountain';
import { findMountain, MOUNTAINS } from './mountains';
import { passCovering, passOn } from './passes';

const WEEKDAY = '2027-01-12';
const CHRISTMAS_WEEK = '2026-12-29';
const on = (id: string, date: string, ...passes: PassProduct[]) => passOn(findMountain(id)!, passes, date);

describe('what a pass is good for, where and when', () => {
  it('reads a saved "ikon" or "epic" as the full pass, covered every day', () => {
    expect(on('aspen-highlands', CHRISTMAS_WEEK, 'ikon')?.covers).toBe(true);
    expect(on('vail', CHRISTMAS_WEEK, 'epic')).toEqual({ pass: 'epic', covers: true, note: null, matters: false });
  });

  it('leaves out the mountains a cheaper version leaves out', () => {
    expect(on('aspen-mountain', WEEKDAY, 'ikon-base')).toMatchObject({ covers: false, note: 'Not on the Ikon Base Pass.' });
    expect(on('snowmass', WEEKDAY, 'ikon-base')?.covers).toBe(true);
    expect(on('telluride', WEEKDAY, 'epic-local')?.covers).toBe(false);
    expect(on('vail', WEEKDAY, 'keystone-plus')?.covers).toBe(false);
    expect(on('breckenridge', WEEKDAY, 'keystone-plus')?.note).toMatch(/until April/);
    expect(on('breckenridge', '2027-04-03', 'keystone-plus')?.covers).toBe(true);
  });

  it('honors blackout dates only where they apply', () => {
    expect(on('vail', CHRISTMAS_WEEK, 'epic-local')).toMatchObject({ covers: false, note: 'Blackout date on the Epic Local Pass.', matters: true });
    expect(on('breckenridge', CHRISTMAS_WEEK, 'epic-local')?.covers).toBe(true);
    expect(on('steamboat', CHRISTMAS_WEEK, 'ikon-base')?.covers).toBe(false);
    expect(on('winter-park', CHRISTMAS_WEEK, 'ikon-base')?.covers).toBe(true);
    // January 2 is outside both sellers' lists.
    expect(on('vail', '2027-01-02', 'epic-local')?.covers).toBe(true);
  });

  it('says to check, rather than deciding, where nobody official confirms the blackout is waived', () => {
    expect(on('arapahoe-basin', CHRISTMAS_WEEK, 'ikon-base')).toMatchObject({ covers: true, matters: true });
    expect(on('arapahoe-basin', WEEKDAY, 'ikon-base')).toMatchObject({ covers: true, matters: false });
    expect(on('alta', WEEKDAY, 'ikon-base')).toMatchObject({ covers: false, note: 'Probably not on the Ikon Base Pass. Check before you go.' });
  });

  it('raises a day that has to be reserved with the pass', () => {
    expect(on('deer-valley', WEEKDAY, 'ikon')).toMatchObject({ covers: true, matters: true });
  });

  it('uses whichever held pass covers the day, and explains the near miss when none does', () => {
    expect(on('arapahoe-basin', WEEKDAY, 'ikon-session', 'mountain-collective')?.pass).toBe('ikon-session');
    expect(on('snowmass', CHRISTMAS_WEEK, 'ikon-base', 'mountain-collective')?.pass).toBe('mountain-collective');
    expect(passCovering(findMountain('vail')!, ['ikon'], WEEKDAY)).toBeNull();
    expect(on('loveland', WEEKDAY, ...HOLDABLE_PASSES)).toBeNull();
  });

  it('names every pass, and covers something with each', () => {
    for (const pass of HOLDABLE_PASSES) {
      expect(PASS_LABELS[pass]).toBeTruthy();
      expect(MOUNTAINS.some((mountain) => passCovering(mountain, [pass], WEEKDAY) === pass)).toBe(true);
    }
  });
});
