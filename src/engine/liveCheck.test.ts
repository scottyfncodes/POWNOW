import { describe, expect, it } from 'vitest';
import { estimated, ranked } from '@/test/liveCheckFixtures';
import { liveCheckContenders, uncertaintyBand } from './liveCheck';

describe('uncertaintyBand: how far live traffic could move an estimate', () => {
  it('widens with road trouble and with the length of the drive', () => {
    expect(uncertaintyBand(estimated('a', 70, 60, 'clear'))).toBe(4);
    expect(uncertaintyBand(estimated('a', 70, 60, 'chains-required'))).toBe(12);
    expect(uncertaintyBand(estimated('a', 70, 120, 'clear'))).toBe(6);
    // No road report: a little more uncertain than a wet road.
    expect(uncertaintyBand(estimated('a', 70, 60, null))).toBe(7);
  });
});

describe('liveCheckContenders: the pick, and only the rivals live traffic could put ahead', () => {
  it('takes the pick first, then rivals whose band reaches it, at most three', () => {
    const plans = [estimated('pick', 80), estimated('close', 76), estimated('near', 72), estimated('also', 71), estimated('far', 50)];
    expect(liveCheckContenders(ranked(plans)).map((plan) => plan.mountain.id)).toEqual(['pick', 'close', 'near']);
  });

  it('asks about the pick alone when nothing is close', () => {
    expect(liveCheckContenders(ranked([estimated('pick', 85, 60, 'clear'), estimated('far', 60, 60, 'clear')])).map((p) => p.mountain.id)).toEqual(['pick']);
  });

  it('offers nothing when the pick cannot be checked: no departure, no call, already live, or not today', () => {
    const pick = estimated('pick', 80);
    const rival = estimated('rival', 79);
    expect(liveCheckContenders(ranked([{ ...pick, departure: null }, rival]))).toEqual([]);
    expect(liveCheckContenders(ranked([{ ...pick, noCall: 'No forecast.' }, rival]))).toEqual([]);
    expect(liveCheckContenders(ranked([{ ...pick, travelBasis: 'traffic' }, rival]))).toEqual([]);
    expect(liveCheckContenders(ranked([{ ...pick, isToday: false }, rival]))).toEqual([]);
    expect(liveCheckContenders({ ...ranked([pick, rival]), noneConfirmedOpen: true })).toEqual([]);
  });

  it('skips a rival it cannot check, without dropping the rest', () => {
    const plans = [estimated('pick', 80), { ...estimated('late', 79), departure: null }, estimated('near', 78)];
    expect(liveCheckContenders(ranked(plans)).map((plan) => plan.mountain.id)).toEqual(['pick', 'near']);
  });
});
