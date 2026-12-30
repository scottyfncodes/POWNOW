import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from '@/config/weights';
import { MOUNTAINS, findMountain } from '@/data/mountains';
import { findOrigin } from '@/data/origins';
import { unavailable } from '@/domain/provenance';
import type { Recommendation } from '@/domain/plan';
import { recommend } from '@/engine/plan';
import { createDemoRegistry } from '@/providers/demo';
import type { ProviderRegistry } from '@/providers/types';
import { estimated, ranked } from '@/test/liveCheckFixtures';
import { DEFAULT_SETTINGS, type RiderSettings } from '@/ui/hooks/usePreferences';
import { HomeScreen, type HomeScreenProps } from './HomeScreen';
import { type HomeView, homeViewFor } from './homeView';

const TODAY = '2026-12-15';

function show(data: Recommendation, { date = TODAY, view = {}, settings = {} }: { date?: string; view?: Partial<HomeView>; settings?: Partial<RiderSettings> } = {}) {
  const reload = vi.fn();
  const noop = () => undefined;
  const props: HomeScreenProps = {
    registry: createDemoRegistry(),
    clock: { today: TODAY, now: 7 * 60 },
    view: { ...homeViewFor('', true), ...view },
    onViewChange: noop,
    plans: { status: 'ready', data, reload },
    snow: { status: 'loading' },
    stations: { status: 'loading' },
    origin: findOrigin('denver'),
    onOriginChange: noop,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    preferences: DEFAULT_PREFERENCES,
    date,
    onDateChange: noop,
    onEditRide: noop,
    onEditLocation: noop,
    sheetOpen: false,
    onOpenMountain: noop,
    onAtMountain: noop,
    onOtherDay: noop,
    todayIsOver: false,
  };
  render(<HomeScreen {...props} />);
  return { reload };
}

const rank = (registry: ProviderRegistry) =>
  recommend(registry, {
    mountains: ['copper', 'keystone', 'breckenridge'].map((id) => findMountain(id)!),
    origin: findOrigin('denver'),
    date: TODAY,
    today: TODAY,
    now: 7 * 60,
  });

afterEach(() => vi.unstubAllEnvs());

/**
 * On 2026-11-30 Open-Meteo answered 429 while every lift board answered, and
 * the app read "Nothing in reach is confirmed open today. 25 have no lift
 * report": it blamed the lifts for a weather outage.
 */
describe('Best day: when nothing can be called', () => {
  it('says the forecast is missing, names no winner, and offers to ask again', async () => {
    const demo = createDemoRegistry();
    const data = await rank({
      ...demo,
      usingDemoData: false,
      weather: { id: 'test-weather', getMountainWeather: async () => unavailable('test-weather', 'Open-Meteo rate limit reached (429).') },
    });
    expect(data.noCallCause).toBe('weather');
    const { reload } = show(data);
    // Once, as the lead: not repeated as the first card's reason for winning.
    expect(screen.getAllByText(/No weather forecast came through for any of the 3 mountains that could be open/)).toHaveLength(1);
    expect(screen.queryByText(/ranked for today|confirmed open/i)).not.toBeInTheDocument();
    expect(screen.queryByText('BEST')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe("Best day: today's winner", () => {
  const field = () => ranked([estimated('keystone', 80, 90), estimated('copper', 77, 95)]);

  it('carries what could ruin the day, in full on the winner and in a line on the rest', () => {
    const data = field();
    for (const plan of data.all) {
      plan.score.risks = [{ key: 'wind', severity: 'serious', title: 'Wind hold risk', detail: 'Gusts to 60 mph.', source: 'forecast' }];
    }
    show(data);
    expect(screen.getByRole('list', { name: 'The best day' })).toHaveTextContent(/Watch out.*Wind hold risk/);
    // The rest say it in a line, without the card.
    expect(within(screen.getByRole('list', { name: /best day first/i })).getAllByRole('button')[0]).toHaveTextContent('Watch out: Wind hold risk');
  });

  it.each([
    ['offers the live traffic check under it when one could be answered', { available: true }, 1],
    ['does not offer a check Google would refuse', { available: false }, 0],
  ])('%s', async (_, answer, buttons) => {
    vi.stubEnv('VITE_DATA_MODE', 'live');
    vi.stubEnv('VITE_API_BASE_URL', '/');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(answer))));
    show(field());
    await act(async () => {});
    expect(screen.queryAllByRole('button', { name: 'Check live traffic' })).toHaveLength(buttons);
    vi.unstubAllGlobals();
  });

  it('does not offer it on demo data', () => {
    show(field());
    expect(screen.queryByRole('button', { name: 'Check live traffic' })).not.toBeInTheDocument();
  });

  it('does not offer it for another day', () => {
    vi.stubEnv('VITE_DATA_MODE', 'live');
    vi.stubEnv('VITE_API_BASE_URL', '/');
    show(field(), { date: '2026-12-16' });
    expect(screen.queryByRole('button', { name: 'Check live traffic' })).not.toBeInTheDocument();
  });
});

describe('the list under the winner', () => {
  const field = () => ranked([estimated('keystone', 80, 90), estimated('copper', 77, 95)]);
  const rows = () => within(screen.getByRole('list', { name: /best day first/i })).getAllByRole('button');

  it('starts at number two: the winner is already the card', () => {
    show(field());
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent(/^2/);
  });

  it('says what is open only from a real report', () => {
    const data = field();
    data.all[1]!.operations = null;
    show(data);
    expect(rows()[0]).toHaveTextContent('No lift report');
  });

  it('everywhere means all of them once, and each one left out of the ranking says why', () => {
    show(field(), { view: { scope: 'all' }, settings: { passes: ['epic'], onlyMyPasses: true } });
    expect(rows()).toHaveLength(MOUNTAINS.length);
    const row = (name: RegExp) => screen.getByRole('button', { name });
    // Reachable from Denver, but independent.
    expect(row(/Loveland/)).toHaveTextContent('Not on your pass');
    expect(row(/Purgatory/)).toHaveTextContent('Too far from Denver for the day');
  });
});
