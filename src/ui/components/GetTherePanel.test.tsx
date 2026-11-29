import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { at } from '@/domain/time';
import { buildPlan } from '@/engine/plan';
import { testInputs, testTravel } from '@/test/fixtures';
import { TRAFFIC_PAUSED_REASON } from '@/providers/live/googleRoutesTraffic';
import { describeRoadReport } from '@/domain/road';
import { GetTherePanel } from './GetTherePanel';

describe('GetTherePanel — when there is no departure, it says why', () => {
  it('late in the evening: too late for today, with the drive right now — not "route service unavailable"', () => {
    const tonight = testTravel({ direction: 'outbound', duration: () => 95, from: at(22, 12), to: at(22, 12) });
    render(<GetTherePanel plan={buildPlan(testInputs({ outbound: tonight }))} />);
    expect(screen.getByText(/too late to ski .* today/i)).toBeInTheDocument();
    expect(screen.queryByText(/route service unavailable/i)).not.toBeInTheDocument();
  });

  it('keeps "route service unavailable" for the case it describes: the route data is down', () => {
    render(<GetTherePanel plan={buildPlan(testInputs({ outbound: 'unavailable' }))} />);
    expect(screen.getByText(/route service unavailable/i)).toBeInTheDocument();
  });

  it('says live traffic is paused, in its own words, when the day budget kept it off every mountain', () => {
    render(<GetTherePanel plan={buildPlan(testInputs({ outbound: 'unavailable', outboundReason: TRAFFIC_PAUSED_REASON }))} />);
    expect(screen.getByText(TRAFFIC_PAUSED_REASON)).toBeInTheDocument();
    expect(screen.queryByText(/route service unavailable/i)).not.toBeInTheDocument();
  });

  it("never shows a provider's raw error as the reason", () => {
    render(<GetTherePanel plan={buildPlan(testInputs({ outbound: 'unavailable', outboundReason: '502 Bad Gateway' }))} />);
    expect(screen.queryByText(/502/)).not.toBeInTheDocument();
    expect(screen.getByText(/route service unavailable/i)).toBeInTheDocument();
  });

  it('shows the road report as the agency\'s, apart from the drive times, and never calls a road clear or safe', () => {
    const plan = {
      ...buildPlan(testInputs({})),
      roadReport: { agency: 'Caltrans', text: 'No chain controls are in effect at this time', condition: 'clear' as const, updatedAt: '2026-12-12T13:00:00Z', scope: 'Chain controls only. Closures are not included.', checkedAt: null, sourceUrl: null, sourceName: null },
      roadReportNote: null,
    };
    render(<GetTherePanel plan={plan} />);
    expect(screen.getByText('Road report')).toBeInTheDocument();
    expect(screen.getByText('Caltrans:')).toBeInTheDocument();
    expect(screen.getByText(/no chain controls are in effect/i)).toBeInTheDocument();
    // No chain controls is not an open road: the line says what it leaves out.
    expect(screen.getByText(/closures are not included/i)).toBeInTheDocument();
    const line = screen.getByText('Road report').parentElement!.textContent!;
    expect(line).not.toMatch(/\b(clear|safe|open|unobstructed|passable)\b/i);
  });

  it("says when the report was checked and links the agency's own page, without claiming to be the agency", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T13:12:00Z'));
    const plan = {
      ...buildPlan(testInputs({})),
      roadReport: { agency: 'CDOT', text: 'Chain law in effect', condition: 'chains-required' as const, updatedAt: '2026-12-12T13:00:00Z', scope: null, checkedAt: '2026-12-12T13:08:00Z', sourceUrl: 'https://www.cotrip.org/', sourceName: 'COtrip' },
      roadReportNote: null,
    };
    render(<GetTherePanel plan={plan} />);
    vi.useRealTimers();
    expect(screen.getByText(/Checked 4 min ago/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /COtrip/ });
    expect(link).toHaveAttribute('href', 'https://www.cotrip.org/');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('says why there is no road report, in the app\'s own words', () => {
    const plan = { ...buildPlan(testInputs({})), roadReport: null, roadReportNote: 'Utah road reports (UDOT) are not connected yet.' };
    render(<GetTherePanel plan={plan} />);
    expect(screen.getByText('Utah road reports (UDOT) are not connected yet.')).toBeInTheDocument();
  });
});

describe('describeRoadReport: never stronger than the report', () => {
  const base = { corridorId: 'x', closures: [], tractionLawInEffect: false, sourceTimestamp: '2026-12-12T13:00:00Z', source: 'CDOT', agency: 'CDOT' };
  it('words each condition as reported, and nothing reported as nothing reported', () => {
    expect(describeRoadReport({ ...base, condition: 'clear', reported: true })).toBe('No chain law or closure reported');
    expect(describeRoadReport({ ...base, condition: 'clear', reported: false })).toBe('Nothing reported on this route right now');
    expect(describeRoadReport({ ...base, condition: 'snow-packed' })).toBe('Snow-packed roads reported');
    expect(describeRoadReport({ ...base, condition: 'chains-required', tractionLawInEffect: true })).toBe('Chain or traction law in effect');
    for (const condition of ['clear', 'wet', 'snow-packed'] as const) {
      expect(describeRoadReport({ ...base, condition, reported: true })).not.toMatch(/\b(clear|safe)\b/i);
    }
  });
});

