import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findMountain } from '@/data/mountains';
import { findOrigin } from '@/data/origins';
import { unavailable } from '@/domain/provenance';
import { recommend } from '@/engine/plan';
import { createDemoRegistry } from '@/providers/demo';
import type { ProviderRegistry } from '@/providers/types';
import { estimated, ranked } from '@/test/liveCheckFixtures';
import { DEFAULT_SETTINGS } from '@/ui/hooks/usePreferences';
import { PicksScreen, type PicksScreenProps } from './PicksScreen';

const TODAY = '2026-12-15';

function show(data: Extract<PicksScreenProps['state'], { status: 'ready' }>['data'], date = TODAY) {
  const reload = vi.fn();
  render(
    <PicksScreen
      state={{ status: 'ready', data, reload }}
      clock={{ today: TODAY, now: 7 * 60 }}
      date={date}
      settings={DEFAULT_SETTINGS}
      onBack={() => undefined}
      onEdit={() => undefined}
      onOpenMountain={() => undefined}
    />,
  );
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
describe('PicksScreen: when nothing can be called', () => {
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
    expect(screen.queryByText(/ranked for today|confirmed open|no lift report/i)).not.toBeInTheDocument();
    expect(screen.queryByText('BEST')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe("PicksScreen: today's winner", () => {
  const field = () => ranked([estimated('keystone', 80, 90), estimated('copper', 77, 95)]);

  it('carries what could ruin the day, and only on the winner', () => {
    const data = field();
    for (const plan of data.all) {
      plan.score.risks = [{ key: 'wind', severity: 'serious', title: 'Wind hold risk', detail: 'Gusts to 60 mph.', source: 'forecast' }];
    }
    show(data);
    const cards = within(screen.getByRole('list', { name: /mountains, best first/i })).getAllByRole('button');
    expect(cards[0]).toHaveTextContent(/Watch out.*Wind hold risk/);
    expect(cards[1]).not.toHaveTextContent('Wind hold risk');
  });

  it('offers the live traffic check under it in live mode', () => {
    vi.stubEnv('VITE_DATA_MODE', 'live');
    vi.stubEnv('VITE_API_BASE_URL', '/');
    show(field());
    expect(screen.getByRole('button', { name: 'Check live traffic' })).toBeInTheDocument();
  });

  it('does not offer it on demo data', () => {
    show(field());
    expect(screen.queryByRole('button', { name: 'Check live traffic' })).not.toBeInTheDocument();
  });

  it('does not offer it for another day', () => {
    vi.stubEnv('VITE_DATA_MODE', 'live');
    vi.stubEnv('VITE_API_BASE_URL', '/');
    show(field(), '2026-12-16');
    expect(screen.queryByRole('button', { name: 'Check live traffic' })).not.toBeInTheDocument();
  });
});
