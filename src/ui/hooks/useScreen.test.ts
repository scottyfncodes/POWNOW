import { describe, expect, it } from 'vitest';
import { hashFor, routeFromHash } from './useScreen';

describe('routeFromHash — every screen is a URL', () => {
  it('reads each screen and the mountain parameter', () => {
    expect(routeFromHash('')).toEqual({ screen: 'snow', mountainId: null });
    expect(routeFromHash('#/snow')).toEqual({ screen: 'snow', mountainId: null });
    // Where the app opens is the bare address.
    expect(hashFor(routeFromHash('#/snow'))).toBe('');
    expect(routeFromHash('#/setup')).toEqual({ screen: 'setup', mountainId: null });
    expect(routeFromHash('#/picks')).toEqual({ screen: 'picks', mountainId: null });
    expect(routeFromHash('#/list')).toEqual({ screen: 'list', mountainId: null });
    expect(routeFromHash('#/later')).toEqual({ screen: 'later', mountainId: null });
    expect(routeFromHash('#/mountain/wolf-creek')).toEqual({ screen: 'mountain', mountainId: 'wolf-creek' });
    expect(routeFromHash('#/profile/wolf-creek')).toEqual({ screen: 'profile', mountainId: 'wolf-creek' });
  });

  it('tolerates a missing slash and any case', () => {
    expect(routeFromHash('#Snow')).toEqual({ screen: 'snow', mountainId: null });
    expect(routeFromHash('#/Mountain/VAIL')).toEqual({ screen: 'mountain', mountainId: 'vail' });
  });

  it('keeps old links working: the map is Snow, plan is Your ride, NOW and Today are the ranked picks', () => {
    expect(routeFromHash('#/map')).toEqual({ screen: 'snow', mountainId: null });
    expect(routeFromHash('#/plan')).toEqual({ screen: 'setup', mountainId: null });
    expect(routeFromHash('#/now')).toEqual({ screen: 'picks', mountainId: null });
    expect(routeFromHash('#/today')).toEqual({ screen: 'picks', mountainId: null });
  });

  it('sends anything unknown to Snow', () => {
    expect(routeFromHash('#/nonsense')).toEqual({ screen: 'snow', mountainId: null });
    // A mountain screen with no mountain is not a place.
    expect(routeFromHash('#/mountain')).toEqual({ screen: 'snow', mountainId: null });
    expect(routeFromHash('#/profile')).toEqual({ screen: 'snow', mountainId: null });
  });

  it('round-trips through hashFor', () => {
    for (const hash of ['', '#/list', '#/setup', '#/picks', '#/later', '#/mountain/eldora', '#/profile/eldora']) {
      expect(hashFor(routeFromHash(hash))).toBe(hash);
    }
  });
});
