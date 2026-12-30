import { describe, expect, it } from 'vitest';
import { homeViewFor } from '@/ui/screens/homeView';
import { hashFor, routeFromHash } from './useScreen';

const HOME = { screen: 'home', mountainId: null };

describe('routeFromHash: every screen is a URL', () => {
  it('reads each screen and the mountain parameter', () => {
    expect(routeFromHash('')).toEqual(HOME);
    expect(hashFor(routeFromHash(''))).toBe('');
    expect(routeFromHash('#/setup')).toEqual({ screen: 'setup', mountainId: null });
    expect(routeFromHash('#/later')).toEqual({ screen: 'later', mountainId: null });
    expect(routeFromHash('#/mountain/wolf-creek')).toEqual({ screen: 'mountain', mountainId: 'wolf-creek' });
    expect(routeFromHash('#/leave')).toEqual({ screen: 'leave', mountainId: null });
    expect(routeFromHash('#/leave/vail')).toEqual({ screen: 'leave', mountainId: 'vail' });
    expect(routeFromHash('#/days')).toEqual({ screen: 'days', mountainId: null });
    // A mountain has one page; links to its old second one still open it.
    expect(routeFromHash('#/profile/wolf-creek')).toEqual({ screen: 'mountain', mountainId: 'wolf-creek' });
  });

  it('tolerates a missing slash and any case', () => {
    expect(routeFromHash('#Setup')).toEqual({ screen: 'setup', mountainId: null });
    expect(routeFromHash('#/Mountain/VAIL')).toEqual({ screen: 'mountain', mountainId: 'vail' });
  });

  it('sends every tab the app used to have to the one page, opened on what it pointed at', () => {
    for (const old of ['#/snow', '#/map', '#/list', '#/picks', '#/now', '#/today']) expect(routeFromHash(old)).toEqual(HOME);
    expect(routeFromHash('#/plan')).toEqual({ screen: 'setup', mountainId: null });
    expect(homeViewFor('#/snow', true)).toMatchObject({ sort: 'fallen', map: false });
    expect(homeViewFor('#/map', true)).toMatchObject({ sort: 'fallen', map: true });
    expect(homeViewFor('#/list', true)).toMatchObject({ sort: 'best', scope: 'all' });
    for (const best of ['', '#/picks', '#/today']) expect(homeViewFor(best, true)).toMatchObject({ sort: 'best', scope: 'near' });
  });

  it('sends anything unknown to the page', () => {
    expect(routeFromHash('#/nonsense')).toEqual(HOME);
    // A mountain screen with no mountain is not a place.
    expect(routeFromHash('#/mountain')).toEqual(HOME);
    expect(routeFromHash('#/profile')).toEqual(HOME);
  });

  it('round-trips through hashFor', () => {
    for (const hash of ['', '#/setup', '#/later', '#/days', '#/mountain/eldora', '#/leave', '#/leave/vail']) {
      expect(hashFor(routeFromHash(hash))).toBe(hash);
    }
  });
});
