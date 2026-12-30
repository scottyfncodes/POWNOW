import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS } from '@/data/origins';
import type { OutlookSignal, TravelOutlook } from '@/domain/outlook';
import type { SkiDayPlan } from '@/domain/plan';
import { at } from '@/domain/time';
import { loadDayInputs, makeContext } from '@/engine/inputs';
import { travelRisk } from '@/engine/outlook';
import { buildPlan } from '@/engine/plan';
import { createDemoRegistry } from '@/providers/demo';
import { OutlookLine, risksBesideOutlook, TravelOutlookPanel } from './TravelOutlook';

afterEach(cleanup);

const demoPlan = async (): Promise<SkiDayPlan> =>
  buildPlan(await loadDayInputs(createDemoRegistry(), MOUNTAINS.find((m) => m.id === 'vail')!, ORIGINS.find((o) => o.id === 'denver')!, makeContext('2027-01-26', '2027-01-26', at(5))));

const pattern: OutlookSignal = { about: 'traffic', state: 'favorable', kind: 'typical', source: 'Usual ski traffic', asOf: null, text: 'Usually light traffic at this hour.' };
const storm: OutlookSignal = { about: 'weather', state: 'high', kind: 'forecast', source: 'Open-Meteo', asOf: new Date().toISOString(), text: 'About 1.2" of snow an hour at Vail Pass around 4:00 PM.' };
const missing: OutlookSignal = { about: 'weather', state: null, kind: 'unavailable', source: '', asOf: null, text: 'No forecast for the road right now.' };
const outlook: TravelOutlook = {
  state: 'high',
  governs: 'return',
  because: storm,
  outbound: { direction: 'outbound', state: 'unknown', because: missing, signals: [missing, pattern] },
  return: { direction: 'return', state: 'high', because: storm, signals: [storm, pattern] },
};

describe('the travel outlook on screen', () => {
  it('is one line on the card: the state, which way, the reason and what it rests on', async () => {
    const { container } = render(<OutlookLine plan={{ ...(await demoPlan()), outlook }} />);
    expect(container.textContent).toBe('Drive High risk on the way home. About 1.2" of snow an hour at Vail Pass around 4:00 PM.Forecast');
  });

  it('does not say the same warning again under it', async () => {
    const plan = await demoPlan();
    const risks = [travelRisk(outlook)!, { key: 'wind', severity: 'serious', title: 'Severe wind', detail: '', source: 'forecast' } as const];
    expect(risksBesideOutlook({ ...plan, outlook, score: { ...plan.score, risks } }).map((risk) => risk.key)).toEqual(['wind']);
  });

  it('shows both directions with every line tagged, and a missing one as missing', async () => {
    render(<TravelOutlookPanel plan={{ ...(await demoPlan()), outlook }} />);
    const panel = within(screen.getByRole('region', { name: 'The round trip' }));
    expect(panel.getByText('Not enough data')).toBeTruthy();
    expect(panel.getByText('High risk')).toBeTruthy();
    expect(panel.getAllByRole('listitem').map((item) => item.querySelector('.srctag')!.textContent)).toEqual(['Unavailable', 'Typical pattern', 'Forecast', 'Typical pattern']);
    expect(panel.getAllByText(/Usual ski traffic, not live/)).toHaveLength(2);
  });

  it('is not shown for a drive that cannot be made any more', async () => {
    const late = buildPlan(await loadDayInputs(createDemoRegistry(), MOUNTAINS.find((m) => m.id === 'vail')!, ORIGINS.find((o) => o.id === 'denver')!, makeContext('2027-01-26', '2027-01-26', at(17))));
    expect(render(<OutlookLine plan={late} />).container.textContent).toBe('');
    expect(render(<TravelOutlookPanel plan={late} />).container.textContent).toBe('');
  });
});
