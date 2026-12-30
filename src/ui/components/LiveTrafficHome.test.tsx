import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { at } from '@/domain/time';
import { LiveTrafficHome } from './LiveTrafficHome';

const VAIL = { lat: 39.6061, lon: -106.355 };
const HOME = { lat: 39.74, lon: -104.99 };
const later = [at(13, 45), at(18, 15)];
const reply = (body: unknown, status = 200) => {
  const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetched);
  return fetched;
};
const show = (times = later) => render(<LiveTrafficHome apiBaseUrl="https://proxy.test" mountain={VAIL} home={HOME} later={times} />);
const check = () => userEvent.click(screen.getByRole('button', { name: 'Check live traffic home' }));

afterEach(() => vi.unstubAllGlobals());

describe('Check live traffic home', () => {
  it('asks nothing until tapped, then once, for now and two later times from the mountain', async () => {
    const fetched = reply({ checkedAt: '2027-01-31T19:00:00Z', drives: [{ durationMinutes: 141, departure: null }, { durationMinutes: 150, departure: 'x' }, { durationMinutes: 104, departure: 'y' }] });
    show();
    expect(fetched).not.toHaveBeenCalled();
    await check();
    expect(fetched).toHaveBeenCalledTimes(1);
    const { routes } = JSON.parse(String(fetched.mock.calls[0]![1]!.body));
    expect(routes).toHaveLength(3);
    expect(routes.map((route: { minute?: number }) => route.minute)).toEqual([undefined, ...later]);
    expect(routes[0]).toMatchObject({ origin: VAIL, destination: HOME });
  });

  it('calls now live and later a Google prediction, under the Google Maps logo, and stores nothing', async () => {
    reply({ checkedAt: '2027-01-31T19:00:00Z', drives: [{ durationMinutes: 141, departure: null }, { durationMinutes: 150, departure: 'x' }, { durationMinutes: 104, departure: 'y' }] });
    show();
    await check();
    const rows = (await screen.findAllByRole('listitem')).map((row) => row.textContent);
    expect(rows).toEqual(['Leaving now2h21Live traffic', 'Leaving 1:45 PM2h30Google prediction', 'Leaving 6:15 PM1h44Google prediction']);
    expect(document.querySelector('.livecheck-gmaps')).toBeInTheDocument();
    expect(localStorage).toHaveLength(0);
    expect(sessionStorage).toHaveLength(0);
  });

  it('never asks about more than two later times, and drops one that has already passed', async () => {
    const fetched = reply({ checkedAt: '2027-01-31T19:00:00Z', drives: [{ durationMinutes: 141, departure: null }, { durationMinutes: 141, departure: null }, { durationMinutes: 104, departure: 'y' }] });
    show([...later, at(20)]);
    await check();
    expect(JSON.parse(String(fetched.mock.calls[0]![1]!.body)).routes).toHaveLength(3);
    expect(await screen.findAllByRole('listitem')).toHaveLength(2);
  });

  it('refused or down: says why and leaves the estimates standing', async () => {
    reply({ error: 'no', upstream: { kind: 'daily_budget_reached' } }, 502);
    show();
    await check();
    expect(await screen.findByRole('status')).toHaveTextContent('The times above are estimates.');
  });
});
