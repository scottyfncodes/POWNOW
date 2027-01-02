import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { SkiDayPlan } from '@/domain/plan';
import { buildPlan } from '@/engine/plan';
import { testInputs } from '@/test/fixtures';
import { DataBadge } from './DataBadge';
import { DataSources } from './DataSources';
import { DepartureWhatIf } from './DepartureWhatIf';
import { GetTherePanel } from './GetTherePanel';
import { MountainCard } from './MountainCard';
import { RecommendationCard } from './RecommendationCard';
import { YourDay } from './YourDay';

/** A plan timed on the route estimate, as the live registry produces it. */
function estimatedPlan(): SkiDayPlan {
  const plan = buildPlan(testInputs({}));
  return {
    ...plan,
    travelBasis: 'estimate',
    dataSources: plan.dataSources.map((source) =>
      source.label === 'Traffic' ? { ...source, provider: 'route-estimate', status: 'estimate' } : source,
    ),
  };
}

describe('an estimated drive is never shown as a verified one', () => {
  it('Get there says it is an estimate, not live traffic, and gives no live congestion read', () => {
    render(<GetTherePanel plan={estimatedPlan()} />);
    expect(screen.getByText('Estimate')).toBeInTheDocument();
    expect(screen.getByText(/not live traffic/i)).toBeInTheDocument();
    expect(screen.queryByText(/at this departure time/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Google Maps' })).not.toBeInTheDocument();
  });

  it('tags the drive on the day card and the ranked card', () => {
    const plan = estimatedPlan();
    const { unmount } = render(<RecommendationCard plan={plan} />);
    expect(screen.getAllByText('Estimate').length).toBeGreaterThanOrEqual(2);
    unmount();
    render(<ol><MountainCard plan={plan} rank={1} onOpen={() => {}} /></ol>);
    // Both directions: the drive home is no better known than the drive up.
    expect(screen.getAllByText('Estimate')).toHaveLength(2);
  });

  it('calls the planner\'s congestion "typical", and notes the timeline\'s drives are estimates', () => {
    const plan = estimatedPlan();
    const { unmount } = render(<DepartureWhatIf plan={plan} />);
    if (plan.departureOptions.length > 1) expect(screen.getByText('Typical traffic')).toBeInTheDocument();
    unmount();
    render(<YourDay plan={plan} />);
    expect(screen.getByText(/drive times: estimated/i)).toBeInTheDocument();
  });

  it('says when a later start stops being worth the drive, and why at that time', () => {
    const plan = estimatedPlan();
    render(<DepartureWhatIf plan={plan} />);
    expect(screen.getByText(/not worth the drive after \d+:\d\d [AP]M/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('slider'), { target: { value: String(plan.departureOptions.length - 1) } });
    expect(screen.getByText(/^Not worth the drive at .* of driving for .* on snow\.$/)).toBeInTheDocument();
  });

  it('shows ESTIMATE, never LIVE, in the data sources and the day badge', () => {
    render(<DataSources sources={estimatedPlan().dataSources} />);
    const row = screen.getByText('Traffic').closest('li')!;
    expect(within(row).getByText('ESTIMATE')).toBeInTheDocument();
    expect(within(row).queryByText('LIVE')).not.toBeInTheDocument();
    expect(within(row).getByText('pownow route estimate')).toBeInTheDocument();
  });

  it('says POW NOW is independent of every agency and provider it credits', () => {
    render(<DataSources sources={estimatedPlan().dataSources} />);
    expect(screen.getByText(/POW NOW is independent\. It is not affiliated with or endorsed by CDOT, Caltrans, UDOT/)).toBeInTheDocument();
  });

  it('badges a plan whose only answering source is the estimate as ESTIMATE', () => {
    render(<DataBadge provenance={{ source: 'estimate', observation: 'projected', confidence: 'low', provider: 'route-estimate', horizonDays: 0 }} />);
    expect(screen.getByText('ESTIMATE')).toBeInTheDocument();
    expect(screen.queryByText(/^LIVE$|PROJECTED/)).not.toBeInTheDocument();
  });
});
