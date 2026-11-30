import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { findMountain } from '@/data/mountains';
import { findOrigin } from '@/data/origins';
import { unavailable } from '@/domain/provenance';
import { recommend } from '@/engine/plan';
import { createDemoRegistry } from '@/providers/demo';
import type { ProviderRegistry } from '@/providers/types';
import { HomeScreen } from './HomeScreen';

/**
 * Today with the weather forecast missing. On 2026-11-30 Open-Meteo answered
 * 429 while every lift board answered, and Today read "NOT YET. Nothing in
 * reach is confirmed open today. 25 have no lift report": it blamed the lifts
 * for a weather outage and called open mountains unconfirmed.
 */
const DATE = '2026-12-15';

async function todayWithoutWeather() {
  const demo = createDemoRegistry();
  const registry: ProviderRegistry = {
    ...demo,
    usingDemoData: false,
    weather: { id: 'test-weather', getMountainWeather: async () => unavailable('test-weather', 'Open-Meteo rate limit reached (429).') },
  };
  return recommend(registry, {
    mountains: ['copper', 'keystone', 'breckenridge'].map((id) => findMountain(id)!),
    origin: findOrigin('denver'),
    date: DATE,
    today: DATE,
    now: 7 * 60,
  });
}

describe('HomeScreen: a missing weather forecast', () => {
  it('says the forecast is missing, not that nothing is open or that lift reports are', async () => {
    const data = await todayWithoutWeather();
    expect(data.noCallCause).toBe('weather');
    const reload = vi.fn();
    const onBrowse = vi.fn();
    render(
      <HomeScreen
        state={{ status: 'ready', data, reload }}
        clock={{ today: DATE, now: 7 * 60 }}
        date={DATE}
        origin={findOrigin('denver')}
        usingDemoData={false}
        onOpenMountain={() => undefined}
        onBrowse={onBrowse}
      />,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('NO CALL YET.');
    expect(screen.getByText("The weather forecast isn't loading.")).toBeInTheDocument();
    expect(screen.getByText(/^No weather forecast came through for any of the 3 mountains that could be open/)).toBeInTheDocument();
    expect(screen.queryByText(/NOT YET|confirmed open|no lift report|opening days/i)).not.toBeInTheDocument();
    // The action is to ask again, not to browse opening days.
    await userEvent.click(screen.getByRole('button', { name: 'Ask for the weather forecast again' }));
    expect(reload).toHaveBeenCalledOnce();
    expect(onBrowse).not.toHaveBeenCalled();
  });
});
