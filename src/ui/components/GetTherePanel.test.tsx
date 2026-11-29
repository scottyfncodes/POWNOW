import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { at } from '@/domain/time';
import { buildPlan } from '@/engine/plan';
import { testInputs, testTravel } from '@/test/fixtures';
import { TRAFFIC_PAUSED_REASON } from '@/providers/live/googleRoutesTraffic';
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

  it('says a drive time is an estimate, and shows no live congestion for it', () => {
    const plan = { ...buildPlan(testInputs({})), travelBasis: 'estimate' as const };
    render(<GetTherePanel plan={plan} />);
    expect(screen.getByText('Estimate')).toBeInTheDocument();
    expect(screen.getByText(/not live traffic/i)).toBeInTheDocument();
    expect(screen.queryByText(/at this departure time/i)).not.toBeInTheDocument();
  });
});
