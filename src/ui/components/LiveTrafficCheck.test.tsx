import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { estimated, ranked } from '@/test/liveCheckFixtures';
import { LIVE_CHECK_NOTES } from '@/providers/live/liveTrafficCheck';
import { LIVE_CHECK_FOOTNOTE, LiveTrafficCheck } from './LiveTrafficCheck';

const answering = (status: number, body: unknown) =>
  vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

const field = () => ranked([estimated('keystone', 80, 90), estimated('copper', 77, 95), estimated('far', 40, 60)]);

describe('Check live traffic: only on request, beside the estimates, never re-ranking', () => {
  it('asks nothing of anyone until the rider taps, and names who it will check', () => {
    const fetchSpy = answering(200, {});
    vi.stubGlobal('fetch', fetchSpy);
    render(<LiveTrafficCheck recommendation={field()} apiBaseUrl="" />);
    expect(screen.getByRole('button', { name: 'Check live traffic' })).toBeInTheDocument();
    expect(screen.getByText(/KEYSTONE and COPPER with live traffic\. Rankings stay on estimates\./)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('img', { name: 'Google Maps' })).not.toBeInTheDocument();
  });

  it('sends one request for the contenders, at their planned departures, and shows live beside the estimate', async () => {
    const recommendation = field();
    const pick = recommendation.best;
    const fetchSpy = answering(200, {
      drives: [
        { departure: '2026-01-17T13:15:00.000Z', durationMinutes: 102, distanceMiles: 80 },
        { departure: null, durationMinutes: 99, distanceMiles: 81 },
      ],
      checkedAt: '2026-01-17T12:40:00.000Z',
    });
    vi.stubGlobal('fetch', fetchSpy);
    render(<LiveTrafficCheck recommendation={recommendation} apiBaseUrl="https://proxy.example.test" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check live traffic' })));

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('https://proxy.example.test/api/live-check');
    const sent = JSON.parse(String(init!.body));
    expect(sent.routes).toHaveLength(2);
    expect(sent.routes[0]).toEqual({
      origin: pick.routeEnds!.origin,
      destination: pick.routeEnds!.destination,
      minute: pick.departure!.departure,
      timeZone: 'America/Denver',
    });
    expect(String(init!.body)).not.toMatch(/api[_-]?key/i);

    await waitFor(() => expect(screen.getByText('1h42')).toBeInTheDocument());
    // Same departure as the plan: the difference from the estimate is shown. Leaving now: it is not.
    expect(screen.getByText('+12m')).toBeInTheDocument();
    expect(screen.getByText(/estimate 1h30/)).toBeInTheDocument();
    expect(screen.getByText('leaving now')).toBeInTheDocument();
    expect(screen.getByText(LIVE_CHECK_FOOTNOTE)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Google Maps' })).toBeInTheDocument();
    // The ranking is untouched: the pick is still the pick.
    expect(recommendation.best.mountain.id).toBe('keystone');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says when the rider has just checked, in its own words, and that these are estimates', async () => {
    vi.stubGlobal('fetch', answering(429, { error: 'x', upstream: { kind: 'rider_cooldown' } }));
    render(<LiveTrafficCheck recommendation={field()} apiBaseUrl="" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check live traffic' })));
    expect(await screen.findByText(`${LIVE_CHECK_NOTES.cooldown} These are estimates.`)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Google Maps' })).not.toBeInTheDocument();
  });

  it('says live traffic is paused when the day budget is spent, and shows no Google text', async () => {
    vi.stubGlobal(
      'fetch',
      answering(503, { error: "Today's Google Routes budget is spent", upstream: { kind: 'daily_budget_reached' } }),
    );
    render(<LiveTrafficCheck recommendation={field()} apiBaseUrl="" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check live traffic' })));
    expect(await screen.findByText(`${LIVE_CHECK_NOTES.paused} These are estimates.`)).toBeInTheDocument();
    expect(screen.queryByText(/Google Routes/)).not.toBeInTheDocument();
  });

  it('falls back to the estimates on a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    render(<LiveTrafficCheck recommendation={field()} apiBaseUrl="" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check live traffic' })));
    expect(await screen.findByText(/These are estimates\./)).toBeInTheDocument();
  });

  it('is not offered when the pick cannot be checked', () => {
    const recommendation = field();
    const { container } = render(
      <LiveTrafficCheck recommendation={{ ...recommendation, best: { ...recommendation.best, departure: null } }} apiBaseUrl="" />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
