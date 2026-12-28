import type { SnowMode } from '@/engine/snowReport';

/** What the one list is sorted by: the ranked day, or one of the three snow questions. */
export type HomeSort = 'best' | SnowMode;

/** How the page is set. Kept above it, so coming back from a mountain finds it as you left it. */
export interface HomeView {
  sort: HomeSort;
  /** `near`: within reach of the starting point, or everywhere while there is none. Otherwise everywhere, or one state's code. */
  scope: string;
  query: string;
  map: boolean;
}

/** The page for someone who has said where they start: their best day. */
export const HOME_VIEW: HomeView = { sort: 'best', scope: 'near', query: '', map: false };

/**
 * An older link opens the page on what it used to point at. With no starting
 * point yet the page opens on the snow coming, everywhere: an answer that is
 * the same for everybody, before any question is asked.
 */
export function homeViewFor(hash: string, hasStart: boolean): HomeView {
  switch (hash.replace(/^#\/?/, '').toLowerCase()) {
    case 'snow':
      return { ...HOME_VIEW, sort: 'fallen' };
    case 'map':
      return { ...HOME_VIEW, sort: 'fallen', map: true };
    case 'list':
      return { ...HOME_VIEW, sort: hasStart ? 'best' : 'coming', scope: 'all' };
    default:
      return hasStart ? HOME_VIEW : { ...HOME_VIEW, sort: 'coming' };
  }
}
