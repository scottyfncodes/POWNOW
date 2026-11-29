import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { SkiDayPlan } from '@/domain/plan';
import { buildPlan } from '@/engine/plan';
import { testInputs } from '@/test/fixtures';
import { DataSources } from './DataSources';
import { GetTherePanel } from './GetTherePanel';
import { GoogleMapsAttribution, usesGoogleRouting } from './GoogleMapsAttribution';
import { RecommendationCard } from './RecommendationCard';
import { Timeline } from './Timeline';

/** A plan whose drive came from live Google Routes curves, as the live registry reports it. */
function googlePlan(overrides: Partial<SkiDayPlan> = {}): SkiDayPlan {
  const plan = buildPlan(testInputs({}));
  return {
    ...plan,
    dataSources: plan.dataSources.map((source) =>
      source.label === 'Traffic' ? { ...source, provider: 'google-routes', status: 'live' } : source,
    ),
    ...overrides,
  };
}

describe('Google Maps attribution, wherever Google drive times are shown', () => {
  it('is the official logo, labelled "Google Maps", 18px tall, never translated', () => {
    render(<GoogleMapsAttribution />);
    const logo = screen.getByRole('img', { name: 'Google Maps' });
    expect(logo).toHaveAttribute('height', '18');
    expect(logo.closest('[translate="no"]')).not.toBeNull();
  });

  it('credits a plan timed on Google traffic, and nothing else', () => {
    expect(usesGoogleRouting(googlePlan())).toBe(true);
    // Demo traffic, a day with no departure, or a Google outage carry no Google content.
    expect(usesGoogleRouting(buildPlan(testInputs({})))).toBe(false);
    expect(usesGoogleRouting(googlePlan({ departure: null }))).toBe(false);
    const down = googlePlan();
    expect(
      usesGoogleRouting({ ...down, dataSources: down.dataSources.map((s) => (s.label === 'Traffic' ? { ...s, status: 'unavailable' as const } : s)) }),
    ).toBe(false);
  });

  it('sits in the Get there panel and the day card when their times are Google\'s', () => {
    const { unmount } = render(<GetTherePanel plan={googlePlan()} />);
    expect(screen.getByRole('img', { name: 'Google Maps' })).toBeInTheDocument();
    unmount();
    render(<RecommendationCard plan={googlePlan()} />);
    expect(screen.getByRole('img', { name: 'Google Maps' })).toBeInTheDocument();
  });

  it('is absent from the same panels on demo traffic', () => {
    render(<GetTherePanel plan={buildPlan(testInputs({}))} />);
    expect(screen.queryByRole('img', { name: 'Google Maps' })).not.toBeInTheDocument();
  });

  it('names Google Maps in the data sources, not an internal id', () => {
    render(<DataSources sources={googlePlan().dataSources} />);
    expect(screen.getByRole('img', { name: 'Google Maps' })).toBeInTheDocument();
    expect(screen.queryByText('google-routes')).not.toBeInTheDocument();
  });

  it('credits the day\'s timeline when its times are Google\'s', () => {
    const plan = googlePlan();
    render(<Timeline events={plan.timeline} googleRouted={usesGoogleRouting(plan)} />);
    expect(screen.getByRole('img', { name: 'Google Maps' })).toBeInTheDocument();
  });
});

