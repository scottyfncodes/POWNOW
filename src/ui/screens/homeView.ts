import type { SnowMode } from '@/engine/snowReport';

/** What the one list is sorted by: the ranked day, or one of the three snow questions. */
export type HomeSort = 'best' | SnowMode;

/** How the page is set. Kept above it, so coming back from a mountain finds it as you left it. */
export interface HomeView {
  sort: HomeSort;
  /** `near`: within reach of the starting point. Otherwise everywhere, or one state's code. */
  scope: string;
  query: string;
  map: boolean;
}

const DEFAULT_VIEW: HomeView = { sort: 'best', scope: 'near', query: '', map: false };

/** An older link opens the page on what it used to point at. */
export function homeViewFor(hash: string): HomeView {
  switch (hash.replace(/^#\/?/, '').toLowerCase()) {
    case 'snow':
      return { ...DEFAULT_VIEW, sort: 'fallen' };
    case 'map':
      return { ...DEFAULT_VIEW, sort: 'fallen', map: true };
    case 'list':
      return { ...DEFAULT_VIEW, scope: 'all' };
    default:
      return DEFAULT_VIEW;
  }
}
