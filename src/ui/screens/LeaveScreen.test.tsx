import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findMountain } from '@/data/mountains';
import { gpsOrigin, ORIGINS } from '@/data/origins';
import type { Origin } from '@/domain/mountain';
import { ok } from '@/domain/provenance';
import { at } from '@/domain/time';
import { createDemoRegistry } from '@/providers/demo';
import type { ProviderRegistry } from '@/providers/types';
import { LeaveScreen } from './LeaveScreen';

const DENVER = ORIGINS.find((origin) => origin.id === 'denver')!;
const VAIL = findMountain('vail')!;
const SUNDAY = '2027-01-31';

function open({ mountainId = 'vail', origin = DENVER, registry = createDemoRegistry() }: { mountainId?: string | null; origin?: Origin | null; registry?: ProviderRegistry } = {}) {
  const onPickMountain = vi.fn();
  const onOriginChange = vi.fn();
  render(<LeaveScreen mountainId={mountainId} registry={registry} clock={{ today: SUNDAY, now: at(12) }} origin={origin} onOriginChange={onOriginChange} onPickMountain={onPickMountain} onBack={() => undefined} />);
  return { onPickMountain, onOriginChange };
}
const locate = (lat: number, lon: number) => {
  const getCurrentPosition = vi.fn((success: PositionCallback) => success({ coords: { latitude: lat, longitude: lon } } as GeolocationPosition));
  vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });
  return getCurrentPosition;
};
const timesShown = () => document.querySelectorAll('.leavetimes-row').length;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('which mountain', () => {
  it('asks for the location only on tap, and uses it for the mountain alone', async () => {
    const asked = locate(VAIL.coordinates.lat + 0.01, VAIL.coordinates.lon);
    const { onPickMountain, onOriginChange } = open({ mountainId: null });
    expect(asked).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Find it from my location' }));
    expect(onPickMountain).toHaveBeenCalledWith('vail');
    expect(onOriginChange).not.toHaveBeenCalled();
    expect(JSON.stringify(localStorage)).not.toContain(String(VAIL.coordinates.lat + 0.01));
  });

  it('says so when that is nowhere near a mountain, and takes a name instead', async () => {
    locate(DENVER.coordinates.lat, DENVER.coordinates.lon);
    const { onPickMountain } = open({ mountainId: null, origin: null });
    await userEvent.click(screen.getByRole('button', { name: 'Find it from my location' }));
    expect(screen.getByRole('alert')).toHaveTextContent("You don't look to be at a mountain we cover.");
    await userEvent.type(screen.getByRole('searchbox'), 'copper');
    await userEvent.click(within(screen.getByRole('list', { name: 'Mountains' })).getAllByRole('button')[0]!);
    expect(onPickMountain).toHaveBeenCalledWith('copper');
  });
});

describe('where home is', () => {
  it.each([
    ['nobody has said', null],
    ['"current location" is the mountain itself', gpsOrigin(VAIL.coordinates.lat, VAIL.coordinates.lon)],
  ])('asks when %s, without offering the current location as an answer', (_, origin) => {
    open({ origin });
    expect(screen.getByText('Where is home?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /current location/i })).not.toBeInTheDocument();
  });
});

describe('the answer', () => {
  it('leads with one sentence, then the times with a range for getting home, no plan needed', async () => {
    open();
    const headline = await screen.findByRole('heading', { level: 1 }, { timeout: 10_000 });
    expect(headline).toHaveTextContent(/^(Leave|Wait|No easy)/);
    expect(timesShown()).toBeGreaterThan(0);
    for (const home of document.querySelectorAll('.leavetimes-home')) expect(home).toHaveTextContent(/^Home \d+:\d\d( [AP]M)? to \d+:\d\d [AP]M$/);
    expect(document.body.textContent).not.toContain('—');
    expect(screen.getByText(/leave the phone alone once you're driving/)).toBeInTheDocument();
  }, 15_000);

  it('closed: says that first, suggests no time, asks Google nothing and links to the agency', async () => {
    vi.stubEnv('VITE_DATA_MODE', 'live');
    vi.stubEnv('VITE_API_BASE_URL', 'https://proxy.test');
    const checked = { source: 'live', observation: 'observed', confidence: 'high', provider: 'stub', horizonDays: 0, fetchedAt: new Date().toISOString() } as const;
    const registry: ProviderRegistry = {
      ...createDemoRegistry(),
      roads: {
        id: 'shut',
        getCorridorStatus: async (corridorId: string) =>
          ok({ corridorId, condition: 'closed', closures: [{ road: 'I-70', location: 'Eisenhower Tunnel', description: 'Closed', startedAt: checked.fetchedAt }], tractionLawInEffect: false, sourceTimestamp: checked.fetchedAt, source: 'CDOT', agency: 'CDOT', reported: true }, checked),
      },
    };
    open({ registry });
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('I-70 is closed on the way home.'), { timeout: 10_000 });
    expect(document.querySelector('.leave-detail')).toHaveTextContent(/^CDOT: Closed/);
    expect(timesShown()).toBe(0);
    expect(screen.queryByRole('button', { name: /live traffic/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /COtrip/ })).toHaveAttribute('href', 'https://maps.cotrip.org/');
  }, 15_000);
});
