import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { buildPlan } from '@/engine/plan';
import { testInputs, testOperations, testSnowpack, testWeather } from '@/test/fixtures';
import { RecommendationCard } from './RecommendationCard';

describe('RecommendationCard — base/peak and snow timeline', () => {
  it('shows base and peak temperature and wind on the front page, with peak marked unavailable rather than copied from base', () => {
    const plan = buildPlan(
      testInputs({
        weather: testWeather({
          temperatureF: 22,
          windMph: 6,
          baseSnowDepthIn: 55,
          peakUnavailable: true,
        }),
      }),
    );
    render(<RecommendationCard plan={plan} />);

    expect(screen.getByText('Base')).toBeInTheDocument();
    expect(screen.getByText('Peak')).toBeInTheDocument();
    expect(screen.getByText('22°F')).toBeInTheDocument();
    // Peak is null on this fixture — it must read as unavailable, not a copy of base.
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
  });

  it('shows a model depth once, as an estimate at the forecast point, never attributed to base or peak', () => {
    const plan = buildPlan(testInputs({ weather: testWeather({ baseSnowDepthIn: 55 }) }));
    render(<RecommendationCard plan={plan} />);
    expect(screen.getByRole('group', { name: /modeled snow depth/i })).toBeInTheDocument();
    expect(screen.getByText('~55"')).toBeInTheDocument();
    expect(screen.getByText(/from the weather model/)).toBeInTheDocument();
    expect(screen.queryByText(/55" depth/)).not.toBeInTheDocument();
  });

  it('shows a measured SNOTEL reading with its station, elevation and distance, labeled MEASURED', () => {
    const plan = buildPlan(
      testInputs({
        weather: testWeather({ baseSnowDepthIn: 55 }),
        snowpack: testSnowpack({ stationName: 'Vail Mountain', stationElevationFt: 10300, distanceMiles: 4.2, snowDepthIn: 61 }),
        usingDemoData: false,
      }),
    );
    render(<RecommendationCard plan={plan} />);
    expect(screen.getByRole('group', { name: /measured snowpack/i })).toBeInTheDocument();
    expect(screen.getByText(/Vail Mountain SNOTEL · 10,300 ft · 4 mi away/)).toBeInTheDocument();
    expect(screen.getByText('61"')).toBeInTheDocument();
    // The station reading wins; the model number is not shown alongside it.
    expect(screen.queryByRole('group', { name: /modeled snow depth/i })).not.toBeInTheDocument();
  });

  it('renders the 5-day snow timeline with distinct modeled and forecast totals', () => {
    const plan = buildPlan(
      testInputs({ weather: testWeather({ past5TotalIn: 14, future5TotalIn: 8 }) }),
    );
    render(<RecommendationCard plan={plan} />);

    expect(screen.getByText('14.0″')).toBeInTheDocument();
    expect(screen.getByText('8.0″')).toBeInTheDocument();
    expect(screen.getByText('MODELED')).toBeInTheDocument();
    expect(screen.queryByText('OBSERVED')).not.toBeInTheDocument();
    expect(screen.getAllByText('FORECAST').length).toBeGreaterThan(0);
  });

  it('replaces the normal verdict and timing with an off-season message when the mountain is closed, shown exactly once', () => {
    const plan = buildPlan(testInputs({ operations: testOperations({ status: 'closed' }) }));
    render(<RecommendationCard plan={plan} />);

    expect(screen.getByRole('status')).toBeInTheDocument();
    // The line and detail each appear exactly once — no duplicate box repeating them lower on the card.
    expect(screen.getAllByText(plan.offSeasonMessage!.line).length).toBe(1);
    expect(screen.getAllByText(plan.offSeasonMessage!.detail).length).toBe(1);
    expect(screen.queryByText('Head home')).not.toBeInTheDocument();
    expect(screen.queryByText('Prime snow')).not.toBeInTheDocument();
    // Base/peak and the snow cycle are still shown — the point is an honest
    // "not today", not a blank screen.
    expect(screen.getByText('Base')).toBeInTheDocument();
  });
});

describe('RecommendationCard — what could ruin the day', () => {
  it('says WATCH OUT with the numbers and the source when the summit is blowing, and the verdict does not oversell it', () => {
    const plan = buildPlan(
      testInputs({ weather: testWeather({ overnightSnowIn: 9, past5TotalIn: 18, windMph: 6, peakWindMph: 58 }) }),
    );
    render(<RecommendationCard plan={plan} />);

    expect(screen.getByRole('region', { name: /watch out/i })).toBeInTheDocument();
    expect(screen.getByText('Severe wind up top')).toBeInTheDocument();
    expect(screen.getByText(/Summit wind 58 mph, gusts to/)).toBeInTheDocument();
    expect(screen.getByText('Forecast')).toBeInTheDocument();
    expect(["LET'S RIDE.", 'SEND IT.', 'GO.', 'WORTH IT.', 'PRETTY CHILL.']).not.toContain(plan.verdict);
  });

  it('shows no notice at all on a quiet day', () => {
    const plan = buildPlan(testInputs({ weather: testWeather({ peakWindMph: 12 }) }));
    render(<RecommendationCard plan={plan} />);
    expect(screen.queryByText(/watch out|heads up/i)).not.toBeInTheDocument();
  });
});

describe('RecommendationCard — decision first', () => {
  it('puts the risk ahead of your day, your day ahead of the why, and the why ahead of the snow detail', () => {
    const plan = buildPlan(testInputs({ weather: testWeather({ overnightSnowIn: 9, past5TotalIn: 18, windMph: 6, peakWindMph: 58 }) }));
    render(<RecommendationCard plan={plan} />);
    const risk = screen.getByRole('region', { name: /watch out/i });
    const why = screen.getByRole('heading', { name: /^Why / });
    const leave = screen.getByText(/^Leave /);
    const base = screen.getByText('Base');
    const follows = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(risk, leave)).toBe(true);
    expect(follows(leave, why)).toBe(true);
    expect(follows(why, base)).toBe(true);
  });
});
