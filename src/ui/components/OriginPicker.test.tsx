import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { findOrigin } from '@/data/origins';
import { OriginPicker } from './OriginPicker';

const user = () => userEvent.setup();

const locateButton = () => screen.getByRole('button', { name: /use my current location/i });
const field = () => screen.getByRole('textbox', { name: /or set/i });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  // @ts-expect-error -- test cleanup of a jsdom global that has no type by default
  delete navigator.geolocation;
});

describe('OriginPicker: use my location', () => {
  const withGps = (getCurrentPosition: (success: PositionCallback, error: PositionErrorCallback) => void) =>
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });

  it('starts from the exact GPS coordinate, never the nearest known city, and never shows it', async () => {
    // A real point in Lakewood, CO, not the center of any known city.
    withGps((success) => success({ coords: { latitude: 39.7047, longitude: -105.0814, accuracy: 12 } } as GeolocationPosition));
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().click(locateButton());

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toMatchObject({ id: 'gps', coordinates: { lat: 39.7047, lon: -105.0814 } });
    expect(document.body.textContent).not.toMatch(/39\.70|105\.08/);
  });

  it('shows a locating state while waiting on the browser', async () => {
    let resolvePosition: PositionCallback = () => {};
    withGps((success) => {
      resolvePosition = success;
    });
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().click(locateButton());
    expect(screen.getByRole('button', { name: /finding your location/i })).toBeDisabled();
    act(() => resolvePosition({ coords: { latitude: 39.7, longitude: -105.1 } } as GeolocationPosition));
    expect(onChange).toHaveBeenCalled();
    expect(locateButton()).toBeEnabled();
  });

  it.each([
    ['denied', { code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 }, /location access is off.*set an address instead/i],
    ['timed out', { code: 3, PERMISSION_DENIED: 1, TIMEOUT: 3 }, /took too long.*set an address instead/i],
    ['failed', { code: 2, PERMISSION_DENIED: 1, TIMEOUT: 3 }, /couldn't find your location.*set an address instead/i],
  ])('says so plainly when location is %s', async (_name, error, message) => {
    withGps((_success, fail) => fail(error as GeolocationPositionError));
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().click(locateButton());
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("says so when the browser can't share a location at all", async () => {
    vi.stubGlobal('navigator', { ...navigator, geolocation: undefined });
    render(<OriginPicker onChange={vi.fn()} />);
    await user().click(locateButton());
    expect(screen.getByText(/can't share your location/i)).toBeInTheDocument();
  });
});

describe('OriginPicker: set an address', () => {
  const answering = (places: unknown, ok = true) => {
    vi.stubEnv('VITE_DATA_MODE', 'live');
    vi.stubEnv('VITE_API_BASE_URL', '/');
    const fetchSpy = vi.fn(async () => Response.json({ places }, { status: ok ? 200 : 502 }));
    vi.stubGlobal('fetch', fetchSpy);
    return fetchSpy;
  };
  const place = (label: string, lat: number, lon: number, exact = false) => ({ name: label.split(',')[exact ? 1 : 0]!.trim(), label, lat, lon, exact });

  it('starts from the address itself, sent in the body and never in a URL', async () => {
    const fetchSpy = answering([place('1600 Broadway, Denver, CO 80202', 39.742, -104.9873, true)]);
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().type(field(), '1600 Broadway, Denver{Enter}');
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    // Its own point, not the middle of Denver.
    expect(onChange).toHaveBeenCalledWith({ id: 'place', name: '1600 Broadway, Denver, CO 80202', shortName: 'Denver', coordinates: { lat: 39.742, lon: -104.9873 } });
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/places');
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ query: '1600 Broadway, Denver' }) });
  });

  it('asks which one when a name could be several places, and uses the known routes of a city it has', async () => {
    answering([place('Frisco, CO', 39.57443, -106.09752), place('Frisco, TX', 33.15067, -96.82361)]);
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().type(field(), 'Frisco{Enter}');
    expect(await screen.findByRole('group', { name: 'Which one?' })).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    await user().click(screen.getByRole('button', { name: 'Frisco, TX' }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'place', name: 'Frisco, TX' }));
    await user().type(field(), '{Enter}');
    await user().click(await screen.findByRole('button', { name: 'Frisco, CO' }));
    expect(onChange).toHaveBeenLastCalledWith(findOrigin('frisco'));
  });

  it('never moves a town to the known city beside it', async () => {
    answering([place('Lakewood, CO', 39.7047, -105.0814)]);
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().type(field(), 'Lakewood{Enter}');
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'place', shortName: 'Lakewood' })));
  });

  it('knows the short names the app itself uses, without asking anyone', async () => {
    const fetchSpy = answering([]);
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().type(field(), 'slc{Enter}');
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(findOrigin('salt-lake-city')));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['1600 Broadway', [], true, /add its town and state/i],
    ['zzqx', [], true, /try the town and state, or a zip/i],
    ['Vail', [], false, /isn't answering/i],
    ['Vail', 'nonsense', true, /isn't answering/i],
    [' ', [], true, /type an address, town or zip/i],
  ])('says what to do when "%s" finds nothing (%j, answered: %s)', async (typed, places, ok, message) => {
    answering(places, ok);
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().type(field(), `${typed}{Enter}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(field()).toHaveAccessibleDescription(message);
    expect(onChange).not.toHaveBeenCalled();
    // Typing again is a fresh question.
    await user().type(field(), 'a');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('knows its own cities with no server to ask, and says that is all the demo knows', async () => {
    const onChange = vi.fn();
    render(<OriginPicker onChange={onChange} />);
    await user().type(field(), 'Moab{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/the demo only knows/i);
    await user().clear(field());
    await user().type(field(), 'santa fe, nm{Enter}');
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(findOrigin('santa-fe')));
  });
});
