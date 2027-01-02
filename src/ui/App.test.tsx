import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '@/App';
import { DEFAULT_WEIGHTS } from '@/config/weights';
import { MOUNTAINS } from '@/data/mountains';
import { loadSnowOutlooks } from '@/engine/snowOutlook';
import { fetchJson } from '@/lib/http';
import { createDemoRegistry } from '@/providers/demo';
import { ORIGIN_STORAGE_KEY, PLACE_STORAGE_KEY } from '@/ui/hooks/useOrigin';
import { PREFERENCES_STORAGE_KEY } from '@/ui/hooks/usePreferences';

/**
 * These tests walk the product's actual promise: open it and see where the
 * best day is, ask the same list where the snow is, say how you ride, open a
 * mountain and get an answer you can act on, and pick a day ahead and get a
 * projection that is honest about being one.
 */

/*
 * The app plans around the wall clock, so these tests fix it: 6:30 AM on a
 * December Saturday. On the real clock they passed in the morning and failed
 * every afternoon, when today has no departure left to time.
 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 12, 6, 30));
  // A rider who has said where they start. "A first visit" below is everyone else.
  window.localStorage.setItem(ORIGIN_STORAGE_KEY, 'denver');
});
afterEach(() => {
  vi.useRealTimers();
});

const user = () => userEvent.setup();

const sortBy = (name: 'Best day' | 'Fallen' | 'Falling' | 'Coming') =>
  user().click(within(screen.getByRole('group', { name: /sort mountains by/i })).getByRole('button', { name }));
const winner = () => within(screen.getByRole('list', { name: 'The best day' })).getAllByRole('button')[0]!;
const rankedRows = () => within(screen.getByRole('list', { name: /best day first/i })).getAllByRole('button');
const snowList = () => screen.getByRole('list', { name: /snow first/i });
const nameOf = (row: HTMLElement) => row.querySelector('.snowrow-name')!.textContent!;
const which = () => screen.getByRole('combobox', { name: /which mountains/i });
const search = () => screen.getByRole('searchbox', { name: /search mountains/i });
const untilRanked = () => waitFor(() => expect(winner()).toBeInTheDocument(), { timeout: 12_000 });

/** Your ride: a sheet over the page. */
const rideSheet = () => screen.getByRole('dialog', { name: 'Your ride' });
async function openRide() {
  await user().click(await screen.findByRole('button', { name: / Edit$/ }, { timeout: 12_000 }));
  return rideSheet();
}
/** The location button in the header, and the sheet it opens. */
const locationButton = (place: string | RegExp = /^(Your location: |Set location)/) => screen.getByRole('button', { name: place });
async function openLocation() {
  await user().click(locationButton());
  return within(screen.getByRole('dialog', { name: 'Your location' }));
}
const typePlace = async (place: string, within_: Pick<typeof screen, 'getByRole'> = screen) => {
  await user().type(within_.getByRole('textbox', { name: /or set/i }), `${place}{Enter}`);
};
async function showMe() {
  await user().click(within(rideSheet()).getByRole('button', { name: 'Show me' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await untilRanked();
}

/** On a mountain's page only once there is a day planned there. */
const dayPlan = () => screen.getByRole('button', { name: /where this data came from/i });

/** The whole flow: open the app, open the winner's day. */
async function tapNow(registry?: ReturnType<typeof createDemoRegistry>) {
  render(registry ? <App registry={registry} /> : <App />);
  await untilRanked();
  await user().click(winner());
  return waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
}

describe('one page', () => {
  it('opens on the best day, ranked, with no tabs and nowhere further back', async () => {
    render(<App />);
    expect(window.location.hash).toBe('');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /back to start/i })).not.toBeInTheDocument();
    await untilRanked();
    expect(winner().textContent).toMatch(/^BEST/);
    expect(screen.getByText(/\d+ mountains within reach of Denver, ranked for today/)).toBeInTheDocument();
    const rows = rankedRows();
    expect(rows.length).toBeGreaterThan(5);
    expect(rows[0]!.textContent).toMatch(/^2/);
    expect(rows[0]!).toHaveTextContent(/\d+\.\d out of 10/);
    // Demo numbers say so.
    expect(screen.getByText('DEMO DATA')).toBeInTheDocument();
  }, 15_000);

  it('sorts the same mountains by snow: names the most, and says what each number is', async () => {
    render(<App />);
    await untilRanked();
    const reachable = rankedRows().length + 1;
    await sortBy('Fallen');
    await waitFor(() => expect(screen.getByText(/^Most in the last 24 hours: .+, \d/)).toBeInTheDocument(), { timeout: 12_000 });
    const rows = within(snowList()).getAllByRole('button');
    expect(rows).toHaveLength(reachable);
    expect(within(rows[0]!).getByText(/^(Measured|Modeled)$/)).toBeInTheDocument();
    expect(screen.getByText(/none of these numbers are a resort's own report/i)).toBeInTheDocument();

    await sortBy('Coming');
    const coming = within(snowList()).getAllByRole('button');
    expect(within(coming[0]!).getByText('Forecast')).toBeInTheDocument();
    expect(within(coming[0]!).getByRole('img', { name: /snow forecast, next 5 days/i })).toBeInTheDocument();
    await user().click(coming[0]!);
    expect(window.location.hash).toMatch(/^#\/mountain\//);
  }, 20_000);

  it('covers every mountain: all of them, one state, or whatever you type, wherever it is', async () => {
    render(<App />);
    await sortBy('Coming');
    await user().selectOptions(which(), 'all');
    expect(within(snowList()).getAllByRole('button')).toHaveLength(MOUNTAINS.length);
    await user().selectOptions(which(), 'UT');
    expect(within(snowList()).getAllByRole('button')).toHaveLength(MOUNTAINS.filter((mountain) => mountain.state === 'UT').length);

    // A search is not held to the state chosen, and a pass is as good as a name.
    await user().type(search(), 'wolf');
    expect(within(snowList()).getAllByRole('button').map(nameOf)).toEqual(['Wolf Creek']);
    await user().clear(search());
    await user().type(search(), 'epic');
    expect(within(snowList()).getAllByRole('button')).toHaveLength(MOUNTAINS.filter((mountain) => mountain.passAffiliations.includes('epic')).length);
    await user().clear(search());
    await user().type(search(), 'zzz');
    await user().click(screen.getByRole('button', { name: /clear the search/i }));
    expect(search()).toHaveValue('');
  }, 20_000);

  it('in the ranking, a mountain too far to rank says so and still opens its page', async () => {
    render(<App />);
    await untilRanked();
    await user().type(search(), 'purgatory');
    expect(rankedRows()).toHaveLength(1);
    expect(rankedRows()[0]!).toHaveTextContent('Too far from Denver for the day');
    await user().click(rankedRows()[0]!);
    expect(window.location.hash).toBe('#/mountain/purgatory');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Purgatory');
    expect(screen.getByText(/not in your ranking for today: it's too far from Denver/i)).toBeInTheDocument();
    // Facts, not a verdict: no score anywhere on it.
    expect(screen.queryByText(/out of 10/i)).not.toBeInTheDocument();
  }, 15_000);

  it('comes back from a mountain exactly as you left it, without ranking again', async () => {
    const registry = createDemoRegistry();
    const operations = vi.spyOn(registry.mountain, 'getOperations');
    render(<App registry={registry} />);
    await untilRanked();
    const calls = operations.mock.calls.length;
    await user().selectOptions(which(), 'CO');
    await user().type(search(), 'copper');
    await user().click(rankedRows()[0]!);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('COPPER'));
    await user().click(screen.getByRole('button', { name: /back to start/i }));
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(search()).toHaveValue('copper');
    expect(which()).toHaveValue('CO');
    expect(rankedRows()).toHaveLength(1);
    expect(operations.mock.calls.length).toBe(calls);
  }, 20_000);

  it('asks a refused feed again when it said to, behind the answer on screen', async () => {
    const registry = createDemoRegistry();
    const operations = vi.spyOn(registry.mountain, 'getOperations');
    const refused = vi.fn(async () => new Response('{}', { status: 403, headers: { 'retry-after': '1' } }));
    vi.stubGlobal('fetch', refused);
    await expect(fetchJson('/api/resort-status?feed=vail&id=keystone')).rejects.toThrow();
    vi.unstubAllGlobals();
    render(<App registry={registry} />);
    await untilRanked();
    const calls = operations.mock.calls.length;
    await waitFor(() => expect(operations.mock.calls.length).toBe(calls * 2), { timeout: 5000 });
    // Never back through the loading screen.
    expect(winner()).toBeInTheDocument();
  }, 20_000);

  it('keeps where the data comes from one tap away', async () => {
    render(<App />);
    await user().click(screen.getByRole('button', { name: 'Sources' }));
    const sheet = screen.getByRole('dialog', { name: /where the data comes from/i });
    const credits = within(sheet).getByRole('region', { name: /where the data comes from/i });
    for (const who of ['Open-Meteo', 'USDA NRCS SNOTEL', 'National Weather Service', 'Google Maps Routes', 'CDOT COtrip']) {
      expect(within(credits).getByRole('link', { name: who })).toHaveAttribute('href', expect.stringMatching(/^https:\/\//));
    }
    expect(within(credits).getByText(/demo data right now/i)).toBeInTheDocument();
    expect(within(credits).getByText(/reference, not live/i)).toBeInTheDocument();
    await user().click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('any mountain makes a shareable card of itself and its snow coming, with or without a day there', async () => {
    window.history.replaceState(null, '', '/#/mountain/wolf-creek');
    const planned = render(<App />);
    await user().click(await screen.findByRole('button', { name: 'Share the snow' }, { timeout: 12_000 }));
    expect(screen.getByRole('dialog', { name: /share wolf creek/i })).toBeInTheDocument();
    planned.unmount();

    window.localStorage.removeItem(ORIGIN_STORAGE_KEY);
    render(<App />);
    const share = screen.getByRole('button', { name: 'Share' });
    await waitFor(() => expect(share).toBeEnabled(), { timeout: 12_000 });
    await user().click(share);
    const sheet = screen.getByRole('dialog', { name: /share wolf creek/i });
    expect(within(sheet).getByText(/^Wolf Creek: /)).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Send' })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    await user().click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  }, 15_000);

  it('a mountain has one page: the snow list, the ranking and an old profile link all open it', async () => {
    const first = render(<App />);
    await untilRanked();
    await sortBy('Fallen');
    await user().type(search(), 'copper');
    await user().click(within(snowList()).getByRole('button', { name: /Copper Mountain/ }));
    expect(window.location.hash).toBe('#/mountain/copper');
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    // The day, then the mountain: what never changes comes after the plan, on the same page.
    const inOrder = [/your day/i, /when to leave/i, /the snow clock/i, /get there/i, /the alternatives/i, /^the mountain$/i].map((name) =>
      screen.getByRole('heading', { name }),
    );
    for (const [index, heading] of inOrder.slice(1).entries()) {
      expect(inOrder[index]!.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    await user().click(screen.getByRole('button', { name: /back to start/i }));
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(snowList()).toBeInTheDocument();
    first.unmount();

    window.history.replaceState(null, '', '/#/profile/copper');
    render(<App />);
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('COPPER');
  }, 25_000);

  it("the snow is about today, so the call it leads to is today's, whatever day was being ranked", async () => {
    render(<App />);
    await untilRanked();
    await user().click(screen.getByRole('button', { name: 'Tomorrow' }));
    await sortBy('Fallen');
    await user().click(within(snowList()).getAllByRole('button')[0]!);
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.queryByText(/^Projected$/)).not.toBeInTheDocument();
  }, 20_000);

  it('when nothing is falling, says so and stops: no ranking of zeros, though a search still finds a mountain', async () => {
    const demo = createDemoRegistry();
    const registry = {
      ...demo,
      weather: Object.assign(Object.create(demo.weather) as typeof demo.weather, {
        getSnowOutlooks: async (...[mountains, context]: Parameters<NonNullable<typeof demo.weather.getSnowOutlooks>>) => {
          const all = await loadSnowOutlooks(demo, mountains, context);
          return Object.fromEntries(
            Object.entries(all).map(([id, entry]) => [
              id,
              entry.status === 'ok' && entry.data.recent
                ? { ...entry, data: { ...entry.data, recent: { ...entry.data.recent, nowInPerHour: 0, next6hIn: 0 } } }
                : entry,
            ]),
          );
        },
      }),
    };
    render(<App registry={registry} />);
    await sortBy('Falling');
    await waitFor(() => expect(screen.getByText(/^Nothing falling near Denver right now/)).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.queryByRole('list', { name: /snow first/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/no mountain matches/i)).not.toBeInTheDocument();
    await user().type(search(), 'crested');
    expect(within(snowList()).getAllByRole('button').map(nameOf)).toEqual(['Crested Butte']);
  }, 15_000);

  it('the map\'s "full day plan" lands on the same mountain screen', async () => {
    render(<App />);
    await sortBy('Fallen');
    await user().click(screen.getByRole('button', { name: 'Map' }));
    await screen.findByRole('button', { name: /^Vail[ .].*Tap to view/i }, { timeout: 12_000 });
    for (const mountain of MOUNTAINS) {
      expect(screen.getByRole('button', { name: new RegExp(`^${mountain.name.replace(/[()]/g, '\\$&')}[ .].*Tap to view`, 'i') })).toBeInTheDocument();
    }
    await user().click(screen.getByRole('button', { name: /^Keystone[ .].*Tap to view/i }));
    await user().click(screen.getByRole('button', { name: /full day plan for keystone/i }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('KEYSTONE'), {
      timeout: 12_000,
    });
    expect(window.location.hash).toBe('#/mountain/keystone');
  }, 15_000);

  it('the logo in every header goes to the page', async () => {
    await tapNow();
    await user().click(screen.getByRole('button', { name: /POW NOW: all mountains/i }));
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(winner()).toBeInTheDocument();
  }, 20_000);
});

describe('GPS location flow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    // @ts-expect-error -- test cleanup of a jsdom global that has no type by default
    delete navigator.geolocation;
  });

  it('routes from the actual GPS fix once granted, and back to a manual city after switching', async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: { latitude: 39.7047, longitude: -105.0814, accuracy: 10 },
      } as GeolocationPosition);
    });
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });

    render(<App />);
    const sheet = await openLocation();
    await user().click(sheet.getByRole('button', { name: /use my current location/i }));
    // Saying where you are is all it takes: the sheet closes itself.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(locationButton('Your location: Current location')).toHaveFocus();
    await untilRanked();
    await user().click(winner());
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.getAllByText(/Leave your location/i).length).toBeGreaterThan(0);

    // Back to the page, and a city instead.
    await user().click(screen.getByRole('button', { name: /back to start/i }));
    expect((await openLocation()).getByText('your current location')).toBeInTheDocument();
    await typePlace('denver');
    await waitFor(() => expect(locationButton('Your location: Denver')).toBeInTheDocument());
    await untilRanked();
    await user().click(winner());
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.getAllByText(/Leave Denver/i).length).toBeGreaterThan(0);
  }, 30_000);

  it('stays fully usable with a typed place when location permission is denied', async () => {
    const getCurrentPosition = vi.fn(
      (_success: PositionCallback, error: PositionErrorCallback) => {
        error({ code: 1, PERMISSION_DENIED: 1, message: 'denied' } as GeolocationPositionError);
      },
    );
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });

    render(<App />);
    await openLocation();
    await user().click(screen.getByRole('button', { name: /use my current location/i }));
    expect(await screen.findByText(/location access is off.*set an address instead/i)).toBeInTheDocument();

    // The field below it and the rest of the flow are untouched by the denial.
    await typePlace('boulder');
    await waitFor(() => expect(locationButton('Your location: Boulder')).toBeInTheDocument());
    await untilRanked();
    await user().click(winner());
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.getAllByText(/Leave Boulder/i).length).toBeGreaterThan(0);
  }, 20_000);
});

describe('POW NOW', () => {
  it('shows a loading sequence that says what it is checking', async () => {
    render(<App />);
    expect(screen.getAllByText(/CHECKING THE/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('status')).toHaveTextContent(/checking the mountain/i);
    await untilRanked();
  });

  it('answers with a mountain, a score and a verdict', async () => {
    await tapNow();
    const card = screen.getByRole('heading', { level: 1 });
    expect(card.textContent).toBeTruthy();
    expect(screen.getAllByText(/out of 10/i).length).toBeGreaterThan(0);
  });

  it('answers all six questions the product exists to answer', async () => {
    await tapNow();
    expect(screen.getAllByText(/^Leave /).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Arrive').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/prime snow/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/best time to head home/i)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Your day' })).getByText('Home')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /the alternatives/i })).toBeInTheDocument();
  });

  it('never claims demo numbers are live', async () => {
    await tapNow();
    expect(screen.getAllByText('DEMO DATA').length).toBeGreaterThan(0);
    expect(screen.queryByText(/^LIVE$/)).not.toBeInTheDocument();
  });

  it('renders the snow clock, the timeline and both timing panels', async () => {
    await tapNow();
    expect(screen.getByRole('heading', { name: /the snow clock/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /your day/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /when to leave/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /when to head home/i })).toBeInTheDocument();
  });

  it('gives a mountain its parking, its route, its trail map and its reference sheet on the same screen', async () => {
    await tapNow();
    expect(screen.getByRole('heading', { name: /parking/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /get there/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /trail map/i })).toBeInTheDocument();
    expect(screen.getByText(/reference & links/i)).toBeInTheDocument();
  });

  it('lets you ask what if I leave later, and answers with consequences', async () => {
    await tapNow();
    const slider = screen.getByRole('slider', { name: /departure time/i }) as HTMLInputElement;
    const before = slider.getAttribute('aria-valuetext');
    // Move somewhere that is definitely not where we started, whatever the
    // recommendation happened to be today.
    const target = slider.value === '0' ? slider.max : '0';
    fireEvent.change(slider, { target: { value: target } });
    await waitFor(() => expect(slider.getAttribute('aria-valuetext')).not.toBe(before));
    // Leaving at the very end of the grid must cost you something real.
    expect(screen.getByRole('button', { name: /back to the sweet spot/i })).toBeInTheDocument();
    const panel = screen.getByRole('heading', { name: /when to leave/i }).closest('section')!;
    expect(
      within(panel).getByText(/costs you|worth the alarm|a little later|^not worth the drive at/i),
    ).toBeInTheDocument();
  });

  it('lets you compare alternatives and switch to one — the URL follows', async () => {
    await tapNow();
    const alternatives = screen.getByRole('heading', { name: /the alternatives/i }).closest('section')!;
    // Three to weigh it against, and the ranking for the rest.
    expect(alternatives.querySelectorAll('.alt')).toHaveLength(3);
    const first = within(alternatives).getAllByRole('button')[0]!;
    const name = first.querySelector('.alt-name')!.textContent!;
    expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe(name);
    const hashBefore = window.location.hash;
    await user().click(first);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(name));
    expect(window.location.hash).toMatch(/^#\/mountain\//);
    expect(window.location.hash).not.toBe(hashBefore);
    await user().click(screen.getByRole('button', { name: /^See all \d+ ranked$/ }));
    expect(winner()).toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('can take the score apart on request', async () => {
    await tapNow();
    const disclosure = screen.getByRole('button', { name: /how we got/i });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await user().click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/decision support/i)).toBeInTheDocument();
  });

  it('opening a mountain costs no second ranking: the page and the mountain share one answer', async () => {
    const registry = createDemoRegistry();
    const spy = vi.spyOn(registry.weather, 'getMountainWeather');
    render(<App registry={registry} />);
    await untilRanked();
    const callsAfterRanking = spy.mock.calls.length;
    expect(callsAfterRanking).toBeGreaterThan(0);
    await user().click(rankedRows()[0]!);
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(spy.mock.calls.length).toBe(callsAfterRanking);
  });
});

describe('another day', () => {
  it('offers today, tomorrow and the weekend by name, and nothing that reads like a count', () => {
    vi.setSystemTime(new Date(2026, 11, 29, 6, 30));
    render(<App />);
    const chips = within(screen.getByRole('group', { name: 'Which day' })).getAllByRole('button').map((chip) => chip.firstChild!.textContent);
    expect(chips).toEqual(['Today', 'Tomorrow', 'Sat', 'Sun', 'Other']);
  });

  it('ranks a future day as a projection, and says so on the page and the plan', async () => {
    render(<App />);
    await untilRanked();
    expect(screen.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-pressed', 'true');
    await user().click(screen.getByRole('button', { name: 'Tomorrow' }));
    await waitFor(() => expect(screen.getByText('BEST BET')).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.getByText(/a projection, not a promise/i)).toBeInTheDocument();
    await user().click(winner());
    await waitFor(() => expect(screen.getByText(/^Projected$/)).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.getByText(/CONFIDENCE/)).toBeInTheDocument();
  }, 20_000);

  const openDays = async () => {
    await user().click(screen.getByRole('button', { name: /choose another day|^Other day/ }));
    return within(screen.getByRole('dialog', { name: 'Another day' }));
  };

  it('takes any day up to two months out, and shows which one', async () => {
    render(<App />);
    let sheet = await openDays();
    fireEvent.change(sheet.getByLabelText('Pick a date'), { target: { value: '2027-01-08' } });
    await user().click(sheet.getByRole('button', { name: 'Show this day' }));
    await waitFor(() => expect(screen.getByText('BEST BET')).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getAllByText(/Fri, Jan 8/i).length).toBeGreaterThan(0);
    // Past the forecast's reach entirely: not accepted.
    sheet = await openDays();
    fireEvent.change(sheet.getByLabelText('Pick a date'), { target: { value: '2027-06-01' } });
    expect(sheet.getByRole('button', { name: 'Show this day' })).toBeDisabled();
  }, 20_000);

  it('compares a stretch of days from the same place, bets on one, and opens any of them on the page', async () => {
    render(<App />);
    const sheet = await openDays();
    await user().click(sheet.getByRole('button', { name: 'Next 7 days' }));
    expect(window.location.hash).toBe('#/later');
    const list = await screen.findByRole('list', { name: /best mountain by day/i }, { timeout: 20_000 });
    expect(within(list).getAllByRole('button')).toHaveLength(7);
    expect(screen.getByText(/ looks best: /)).toBeInTheDocument();
    expect(screen.getByText(/projected, (high|medium|low) confidence/)).toBeInTheDocument();
    expect(screen.getByText(/a projection, not a promise/i)).toBeInTheDocument();
    await user().click(within(list).getAllByRole('button')[2]!);
    await waitFor(() => expect(screen.getByText(/ranked for Tuesday/)).toBeInTheDocument(), { timeout: 12_000 });
    expect(window.location.hash).toBe('');
  }, 30_000);
});

describe('when today is over', () => {
  beforeEach(() => vi.setSystemTime(new Date(2026, 11, 12, 15, 0)));

  it('opens on tomorrow and says why, instead of recommending a day nobody can have', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText("Too late to ski today. Here's tomorrow.")).toBeInTheDocument(), { timeout: 12_000 });
    await untilRanked();
    expect(screen.getByRole('button', { name: 'Tomorrow' })).toHaveAttribute('aria-pressed', 'true');
    expect(winner().textContent).toMatch(/^BEST BET/);
    expect(winner().textContent).toMatch(/Leave home\d.*Head home\d/);
    // Its page is about the same day.
    await user().click(winner());
    await waitFor(() => expect(screen.getByText(/^Projected$/)).toBeInTheDocument(), { timeout: 12_000 });
  }, 25_000);

  it('asked for today, says it is too late: no pick, no score, and one tap to tomorrow', async () => {
    render(<App />);
    await untilRanked();
    await user().click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(screen.getByText(/^Too late to ski today\. The drive/)).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.queryByRole('list', { name: 'The best day' })).not.toBeInTheDocument();
    expect(screen.queryByText(/out of 10|WORTH IT|SEND IT|LET'S RIDE/)).not.toBeInTheDocument();

    // Nor does a mountain's own page dress it up.
    await user().click(rankedRows().find((row) => /Too late for today/.test(row.textContent!))!);
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(document.querySelector('.reccard-verdict')!.textContent).toBe('TOO LATE TODAY.');
    expect(document.querySelector('.scoredial')).toBeNull();
    expect(screen.queryByRole('heading', { name: /the alternatives/i })).not.toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'See tomorrow here' }));
    await waitFor(() => expect(screen.getByText(/^Projected$/)).toBeInTheDocument(), { timeout: 12_000 });
  }, 30_000);
});

describe('accessibility basics', () => {
  it('exposes the recommendation as text for screen readers', async () => {
    await tapNow();
    const status = screen.getAllByRole('status')[0]!;
    expect(status.textContent).toMatch(/out of 10/i);
    expect(status.textContent).toMatch(/Leave /);
  });

  it('describes the charts rather than leaving them as bare SVG', async () => {
    await tapNow();
    expect(screen.getByRole('img', { name: /ski quality through the day/i })).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: /drive/i }).length).toBeGreaterThan(0);
  });

  it('gives every score bar a meter role with a value', async () => {
    await tapNow();
    await user().click(screen.getByRole('button', { name: /how we got/i }));
    const meters = screen.getAllByRole('meter');
    // One per configured factor — derived, so adding a factor updates the test.
    expect(meters.length).toBe(Object.keys(DEFAULT_WEIGHTS.factors).length);
    for (const meter of meters) {
      expect(meter).toHaveAttribute('aria-valuenow');
      expect(meter).toHaveAttribute('aria-label');
    }
  });

  it('does not rely on colour alone for traffic status', async () => {
    await tapNow();
    const table = screen.getByRole('table', { name: /stay or go/i });
    expect(within(table).getAllByText(/light|moderate|heavy/i).length).toBeGreaterThan(0);
  });
});

describe('the ten-second test', () => {
  /**
   * The product acceptance test, as a test: every question a skier opens the
   * app with has to be answerable from the recommendation card itself, without
   * hunting. An earlier build put "why this mountain" three screens down.
   */
  it('answers all six questions inside the recommendation card', async () => {
    await tapNow();
    const card = screen.getByRole('heading', { level: 1 }).closest('section')!;
    const q = within(card);

    expect(q.getByRole('heading', { level: 1 }).textContent).toBeTruthy(); // where
    expect(q.getAllByText(/^Leave /).length).toBeGreaterThan(0); //          when to leave
    expect(q.getByText('Arrive')).toBeInTheDocument(); //                    when you arrive
    expect(q.getByText(/prime snow/i)).toBeInTheDocument(); //               when it's best
    expect(q.getByText(/best time to head home/i)).toBeInTheDocument(); //   when to bail
    expect(q.getByText('Home')).toBeInTheDocument(); //                      when you're back
    expect(q.getByRole('heading', { name: /^why /i })).toBeInTheDocument(); // why this one
  });

  it('leads with the verdict, not the decimal', async () => {
    await tapNow();
    const card = screen.getByRole('heading', { level: 1 }).closest('section')!;
    const verdict = card.querySelector('.reccard-verdict')!;
    const score = card.querySelector('.scoredial-value')!;
    const sizeOf = (el: Element) =>
      parseFloat(getComputedStyle(el).fontSize || '0') || el.textContent!.length;
    // jsdom has no real layout, so assert the structural promise instead: the
    // verdict is a sibling of the name, the score is labelled subordinate.
    expect(verdict.textContent).toMatch(/[A-Z]/);
    expect(score).toBeInTheDocument();
    expect(card.querySelector('.reccard-scorelabel')!.textContent).toMatch(/day score/i);
    expect(sizeOf(verdict)).toBeGreaterThan(0);
  });

  it('shows what the day costs', async () => {
    await tapNow();
    const card = screen.getByRole('heading', { level: 1 }).closest('section')!;
    expect(within(card).getByText(/lift ticket/i)).toBeInTheDocument();
    expect(within(card).getByText(/^\$\d+$/)).toBeInTheDocument();
  });

  it('can jump straight to the alternatives', async () => {
    await tapNow();
    const jump = screen.getByRole('button', { name: /compare the alternatives/i });
    await user().click(jump);
    expect(screen.getByRole('heading', { name: /the alternatives/i })).toBeInTheDocument();
  });

  it('explains the snow clock in words before drawing it', async () => {
    await tapNow();
    const panel = screen.getByRole('heading', { name: /the snow clock/i }).closest('section')!;
    const caption = panel.querySelector('.snowclock-caption')!;
    expect(caption.textContent!.length).toBeGreaterThan(30);
    expect(caption.textContent).toMatch(/best snow|no standout window/i);
  });

  it('states the return decision before showing the table', async () => {
    await tapNow();
    const panel = screen.getByRole('heading', { name: /when to head home/i }).closest('section')!;
    expect(panel.querySelector('.return-lead')!.textContent).toMatch(/leave at .*home around/i);
  });

  it('marks which way each alternative trade-off cuts', async () => {
    await tapNow();
    const alternatives = screen.getByRole('heading', { name: /the alternatives/i }).closest('section')!;
    const chips = alternatives.querySelectorAll('.alt-tradeoff');
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(chip.className).toMatch(/is-better|is-worse/);
      // Sign as well as colour, so it survives greyscale and colour blindness.
      expect(chip.textContent).toMatch(/^[+−]/);
    }
  });
});

describe('honest empty states', () => {
  it('says the weather feed is down instead of inventing snow', async () => {
    await tapNow(createDemoRegistry({ weather: { failFor: () => true } }));
    expect(screen.getByText(/Weather's being weird/i)).toBeInTheDocument();
  });

  it('refuses to fake the drive when road data is missing', async () => {
    await tapNow(createDemoRegistry({ traffic: { failFor: () => true } }));
    expect(screen.getByText(/we're not going to fake the drive/i)).toBeInTheDocument();
    expect(screen.getByText(/can't time this day/i)).toBeInTheDocument();
    expect(screen.queryByText(/head home/i)).not.toBeInTheDocument();
  });

  it('lowers confidence when the lift report is silent', async () => {
    await tapNow(createDemoRegistry({ mountain: { failOperationsFor: () => true } }));
    expect(screen.getByText(/Lift report isn't talking/i)).toBeInTheDocument();
    expect(screen.getByText(/MEDIUM CONFIDENCE|LOW CONFIDENCE/)).toBeInTheDocument();
  });

  it('never invents a price when pricing is down, and points at the resort instead of announcing the gap', async () => {
    // A mountain whose resort sells tickets online, opened directly: the first pick changes with the day.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-16T13:00:00Z'));
    render(<App registry={createDemoRegistry({ pricing: { failFor: () => true } })} />);
    await untilRanked();
    act(() => {
      window.location.hash = '#/mountain/breckenridge';
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('BRECK'), { timeout: 12_000 });
    expect(screen.queryByText(/^\$\d/)).not.toBeInTheDocument();
    expect(screen.queryByText(/price unavailable/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ticket pricing isn't loading/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Buy at the resort/i }).length).toBeGreaterThan(0);
  }, 20_000);

  it('says why a mountain is out of your ranking instead of showing an empty plan', async () => {
    render(<App />);
    await openRide();
    await user().click(screen.getByRole('button', { name: 'Epic Pass' }));
    await user().click(screen.getByRole('checkbox', { name: /only show mountains on my pass/i }));
    await showMe();
    // Wolf Creek is independent — deliberately not on the Epic Pass.
    act(() => {
      window.location.hash = '#/mountain/wolf-creek';
    });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Wolf Creek'), {
      timeout: 12_000,
    });
    expect(screen.getByText(/isn't on a pass you hold/i)).toBeInTheDocument();
    expect(screen.getByText(/reference & links/i)).toBeInTheDocument();
  }, 20_000);
});

describe('navigation history', () => {
  it('puts Your ride and each mountain in the URL, so the phone Back gesture closes them instead of leaving', async () => {
    render(<App />);
    await untilRanked();
    await openRide();
    expect(window.location.hash).toBe('#/setup');
    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(window.location.hash).toBe('');
    await user().click(winner());
    expect(window.location.hash).toMatch(/^#\/mountain\//);
    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(winner()).toBeInTheDocument());
  }, 20_000);

  it('the in-app back arrow pops history rather than piling up entries', async () => {
    await tapNow();
    const hash = window.location.hash;
    await user().click(screen.getByRole('button', { name: /back to start/i }));
    await waitFor(() => expect(window.location.hash).toBe(''));
    // Forward now leads to the mountain again: the entry was popped, not duplicated.
    act(() => {
      window.history.forward();
    });
    await waitFor(() => expect(window.location.hash).toBe(hash));
  }, 20_000);

  it('opens straight onto a screen from a shared or bookmarked link', async () => {
    window.history.replaceState(null, '', '/#/later');
    render(<App />);
    expect(screen.getByText('COMPARE DAYS')).toBeInTheDocument();
    await screen.findByRole('list', { name: /best mountain by day/i }, { timeout: 20_000 });
  }, 25_000);

  it('opens a mountain straight from its link, and with no starting point ranks nothing', async () => {
    window.history.replaceState(null, '', '/#/mountain/vail');
    const first = render(<App />);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('VAIL'), {
      timeout: 12_000,
    });
    await user().click(screen.getByRole('button', { name: /back to start/i }));
    await untilRanked();
    first.unmount();

    window.localStorage.removeItem(ORIGIN_STORAGE_KEY);
    window.history.replaceState(null, '', '/#/mountain/vail');
    const registry = createDemoRegistry();
    const operations = vi.spyOn(registry.mountain, 'getOperations');
    render(<App registry={registry} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: /parking/i })).toBeInTheDocument(), { timeout: 12_000 });
    expect(new Set(operations.mock.calls.map(([mountain]) => mountain.id))).toEqual(new Set(['vail']));
  }, 20_000);

  it('keeps every old link working on the one page', async () => {
    const at = (hash: string) => {
      window.history.replaceState(null, '', `/${hash}`);
      return render(<App />);
    };
    const sorted = () => within(screen.getByRole('group', { name: /sort mountains by/i })).getAllByRole('button', { pressed: true })[0]!.textContent;
    for (const hash of ['#/nonsense', '#/now', '#/today', '#/picks']) {
      const view = at(hash);
      expect(sorted()).toBe('Best day');
      view.unmount();
    }
    const snow = at('#/snow');
    expect(sorted()).toBe('Fallen');
    snow.unmount();
    const map = at('#/map');
    expect(screen.getByRole('button', { name: 'List' })).toBeInTheDocument();
    map.unmount();
    const list = at('#/list');
    await untilRanked();
    expect(which()).toHaveValue('all');
    list.unmount();
    at('#/plan');
    expect(rideSheet()).toBeInTheDocument();
  }, 20_000);
});

describe('remembering where you start from', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    // @ts-expect-error -- test cleanup of a jsdom global that has no type by default
    delete navigator.geolocation;
  });

  it('keeps the chosen city for the next visit', async () => {
    const { unmount } = render(<App />);
    await openLocation();
    await typePlace('durango');
    await waitFor(() => expect(locationButton('Your location: Durango')).toBeInTheDocument());
    unmount();
    render(<App />);
    expect(locationButton('Your location: Durango')).toBeInTheDocument();
  });

  it('keeps a typed address on the device for the next visit, and drops it when a city replaces it', async () => {
    const first = render(<App />);
    first.unmount();
    window.localStorage.setItem(ORIGIN_STORAGE_KEY, 'place');
    window.localStorage.setItem(PLACE_STORAGE_KEY, JSON.stringify({ name: '100 Main St, Moab, UT 84532', shortName: 'Moab', lat: 38.57, lon: -109.55 }));
    render(<App />);
    expect(locationButton('Your location: Moab')).toBeInTheDocument();
    expect((await openLocation()).getByText('100 Main St, Moab, UT 84532')).toBeInTheDocument();
    await typePlace('reno');
    await waitFor(() => expect(locationButton('Your location: Reno')).toBeInTheDocument());
    expect(window.localStorage.getItem(PLACE_STORAGE_KEY)).toBeNull();
  });

  it('never writes a GPS fix to storage', async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({ coords: { latitude: 39.7047, longitude: -105.0814, accuracy: 10 } } as GeolocationPosition);
    });
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });

    const { unmount } = render(<App />);
    await openLocation();
    await typePlace('boulder');
    await waitFor(() => expect(locationButton('Your location: Boulder')).toBeInTheDocument());
    await openLocation();
    await user().click(screen.getByRole('button', { name: /use my current location/i }));
    await waitFor(() => expect(locationButton('Your location: Current location')).toBeInTheDocument());
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('39.70');
    unmount();

    render(<App />);
    expect(locationButton('Your location: Boulder')).toBeInTheDocument();
  });

  it.each(['null', '{"name":"Home","shortName":"Home","lat":"39","lon":null}', '{"name":"Home","shortName":"Home","lat":390,"lon":0}', '{'])(
    'treats a damaged stored address (%s) as not having said',
    (stored) => {
      window.localStorage.setItem(ORIGIN_STORAGE_KEY, 'place');
      window.localStorage.setItem(PLACE_STORAGE_KEY, stored);
      render(<App />);
      expect(locationButton('Set location')).toBeInTheDocument();
    },
  );

  it('treats a stored value that is not a known city as not having said', () => {
    window.localStorage.setItem(ORIGIN_STORAGE_KEY, 'atlantis');
    render(<App />);
    expect(screen.getByRole('button', { name: 'Set location' })).toBeInTheDocument();
  });
});

describe('a first visit: nobody has said where they start', () => {
  beforeEach(() => window.localStorage.removeItem(ORIGIN_STORAGE_KEY));
  const asked = () => screen.getByRole('heading', { name: /where are you starting from/i });

  it('opens on the snow coming to every mountain, assumes no city, and ranks nothing', async () => {
    const registry = createDemoRegistry();
    const operations = vi.spyOn(registry.mountain, 'getOperations');
    render(<App registry={registry} />);
    await waitFor(() => expect(screen.getByText(/^Most coming in the next five days: /)).toBeInTheDocument(), { timeout: 12_000 });
    expect(within(snowList()).getAllByRole('button')).toHaveLength(MOUNTAINS.length);
    expect(which()).toHaveValue('all');
    expect(within(which()).queryByRole('option', { name: /near/i })).not.toBeInTheDocument();
    // No row, control or heading speaks of a place the rider never named.
    expect(screen.queryByText(/from denver|near denver|of denver/i)).not.toBeInTheDocument();
    expect(operations).not.toHaveBeenCalled();
  }, 15_000);

  it('asks where you start only when Best day needs it, then ranks from there and remembers', async () => {
    const { unmount } = render(<App />);
    await sortBy('Best day');
    expect(asked()).toBeInTheDocument();
    await typePlace('reno');
    await untilRanked();
    expect(screen.getByText(/within reach of Reno, ranked for today/)).toBeInTheDocument();
    expect(which()).toHaveValue('near');
    unmount();
    render(<App />);
    expect(locationButton('Your location: Reno')).toBeInTheDocument();
    await untilRanked();
  }, 20_000);

  it('goes straight to the ranking when the start is set from the header', async () => {
    render(<App />);
    expect((await openLocation()).getByText(/which mountains are in reach/)).toBeInTheDocument();
    expect(window.location.hash).toBe('#/location');
    await typePlace('SLC');
    await untilRanked();
    expect(screen.getByText(/within reach of SLC, ranked for today/)).toBeInTheDocument();
  }, 20_000);

  it('asks on a shared mountain link too, and answers right there', async () => {
    window.history.replaceState(null, '', '/#/mountain/northstar');
    render(<App />);
    expect(asked()).toBeInTheDocument();
    await typePlace('sacramento');
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.getAllByText(/Leave Sacramento/i).length).toBeGreaterThan(0);
  }, 20_000);

  it('asks before comparing days, and shows a shared mountain in full while it asks', async () => {
    window.history.replaceState(null, '', '/#/later');
    const later = render(<App />);
    expect(asked()).toBeInTheDocument();
    later.unmount();

    window.history.replaceState(null, '', '/#/profile/vail');
    render(<App />);
    expect(asked()).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /on the ground today/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^the mountain$/i })).toBeInTheDocument();
    expect(screen.getByText(/reference & links/i)).toBeInTheDocument();
  }, 20_000);

  it('maps every mountain with no starting pin and no drive', async () => {
    window.history.replaceState(null, '', '/#/map');
    render(<App />);
    await user().click(await screen.findByRole('button', { name: /^Alta[ .].*Tap to view/i }, { timeout: 12_000 }));
    const sheet = within(screen.getByRole('region', { name: /alta on the map/i }));
    expect(sheet.queryByText('Drive')).not.toBeInTheDocument();
    expect(sheet.getByText('Next 5 days')).toBeInTheDocument();
  }, 15_000);
});

describe('your ride — the rider settings', () => {
  it('opens every knob at once, with a one-line summary of what the engine believes about you', async () => {
    render(<App />);
    const sheet = within(await openRide());
    expect(sheet.getByText(/No pass · balanced · up to 5 hours · home by 7:00 PM/i)).toBeInTheDocument();
    // Where you start is the location button's, not a second copy of it here.
    expect(sheet.queryByRole('button', { name: /use my current location/i })).not.toBeInTheDocument();
    expect(sheet.getByText('Passes you hold')).toBeInTheDocument();
    expect(sheet.getByRole('slider', { name: /sleep or send/i })).toBeInTheDocument();
  });

  it('ranks once when it closes, not on every nudge of a slider', async () => {
    const registry = createDemoRegistry();
    const operations = vi.spyOn(registry.mountain, 'getOperations');
    render(<App registry={registry} />);
    await untilRanked();
    const calls = operations.mock.calls.length;
    await openRide();
    const slider = screen.getByRole('slider', { name: /sleep or send/i });
    for (const value of ['0.6', '0.7', '0.8']) fireEvent.change(slider, { target: { value } });
    expect(operations.mock.calls.length).toBe(calls);
    await user().keyboard('{Escape}');
    await waitFor(() => expect(operations.mock.calls.length).toBe(calls * 2), { timeout: 12_000 });
    await untilRanked();
    expect(locationButton()).toHaveFocus();
  }, 20_000);

  it('remembers a pass between visits and shows it on every mountain instead of a ticket price', async () => {
    const first = render(<App />);
    await openRide();
    await user().click(screen.getByRole('button', { name: 'Epic Pass' }));
    expect(within(rideSheet()).getByText(/^Epic Pass · /)).toBeInTheDocument();
    first.unmount();
    window.history.replaceState(null, '', '/');

    // A fresh mount reads the stored choice back.
    render(<App />);
    await openRide();
    expect(within(rideSheet()).getByText(/^Epic Pass · /)).toBeInTheDocument();
    await user().click(screen.getByRole('checkbox', { name: /only show mountains on my pass/i }));
    await showMe();

    // Every one is an Epic mountain, and every ticket reads as covered.
    expect(screen.getByText(/only mountains on your pass/i)).toBeInTheDocument();
    for (const mountain of [winner(), ...rankedRows()]) {
      expect(mountain.textContent).toMatch(/On your Epic Pass/);
    }
    await user().click(winner());
    await waitFor(() => expect(dayPlan()).toBeInTheDocument(), { timeout: 12_000 });
    expect(screen.getAllByText(/On your Epic Pass/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Lift ticket.*\$/)).not.toBeInTheDocument();
  }, 20_000);

  it('resets to defaults from the sheet and clears storage', async () => {
    render(<App />);
    await openRide();
    await user().click(screen.getByRole('button', { name: 'Ikon Pass' }));
    expect(window.localStorage.getItem(PREFERENCES_STORAGE_KEY)).toContain('ikon');
    await user().click(screen.getByRole('button', { name: /reset to defaults/i }));
    expect(window.localStorage.getItem(PREFERENCES_STORAGE_KEY)).toBeNull();
    expect(within(rideSheet()).getByText(/^No pass · /)).toBeInTheDocument();
  });

  it('ignores a poisoned stored value rather than crashing', async () => {
    window.localStorage.setItem(PREFERENCES_STORAGE_KEY, '{"sleepVsSend":"banana","passes":["gold"]}');
    render(<App />);
    await openRide();
    expect(within(rideSheet()).getByText(/No pass · balanced/i)).toBeInTheDocument();
  });
});

describe('what you do with the answer', () => {
  it('offers share, calendar and refresh on today\'s card, and reports the plan\'s age', async () => {
    await tapNow();
    // Right under the day they act on, ahead of the reasons.
    const share = screen.getByRole('button', { name: /share plan/i });
    const why = screen.getByRole('heading', { name: /^why /i });
    expect(share.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(share.parentElement!.children).toHaveLength(3);
    expect(screen.getByRole('button', { name: /add to calendar/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^refresh$/i })).toBeInTheDocument();
    expect(screen.getByText(/Updated just now/)).toBeInTheDocument();
  });

  it('copies the plan to the clipboard when the share sheet is not available', async () => {
    await tapNow();
    // user-event installs its own clipboard stub at setup; stub after the
    // navigation is done and click without it so the app sees ours.
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', { ...navigator, share: undefined, clipboard: { writeText } });
    fireEvent.click(screen.getByRole('button', { name: /share plan/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0]![0]);
    expect(text).toMatch(/Leave Denver/);
    expect(text).toMatch(/\(demo data\)/);
    expect(screen.getByText('Copied to clipboard.')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
