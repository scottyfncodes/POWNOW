import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { findOrigin } from '@/data/origins';
import type { RoadStatus } from '@/domain/road';
import { describeRoadReport } from '@/domain/road';
import { at } from '@/domain/time';
import { loadDayInputs, makeContext } from '@/engine/inputs';
import { buildPlan } from '@/engine/plan';
import { createDemoRegistry } from '@/providers/demo';
import { unavailable } from '@/domain/provenance';
import type { RoadConditionProvider } from '@/providers/types';
import { normalizeChainControl } from '../../../server/index.mjs';
import real from '@/test/fixtures-data/caltrans-chain-controls.json';
import { CaltransRoadProvider, type ChainControlPoint } from './caltransRoad';
import { EstimateTrafficProvider } from './estimateTraffic';
import { clearProviderCaches } from './fetchCache';
import { RoadReportsProvider } from './roadReports';

const TODAY = '2026-12-12';
const today = makeContext(TODAY, TODAY, at(6));

/** The proxy's answer, built from real Caltrans records (captured 2026-11-29) with chosen statuses. */
function proxy(points: ChainControlPoint[], failed: number[] = []) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      String(url).endsWith('/api/chain-controls')
        ? new Response(JSON.stringify({ points, districts: { ok: [2, 3, 6, 7, 8, 9, 10].filter((d) => !failed.includes(d)), failed }, sourceTimestamp: '2026-12-12T13:00:00Z' }), { status: 200 })
        : new Response('{}', { status: 404 }),
    ),
  );
}
const bearValley = normalizeChainControl(real.bearValley)!;
const ebbettsClosed = normalizeChainControl(real.ebbettsClosed)!;
const mammoth = normalizeChainControl(real.mammoth)!;
const withStatus = (point: ChainControlPoint, status: string, description: string): ChainControlPoint => ({ ...point, status, description });
const R2 = 'Chains or traction devices are required on all vehicles except four wheel / all wheel drive vehicles with snow treaded tires on all wheels.';

afterEach(() => {
  vi.unstubAllGlobals();
  clearProviderCaches();
});

describe('the Caltrans proxy reads CWWP2 records', () => {
  it('keeps a real record, its route, place, code and Caltrans\' own words, with the time in UTC', () => {
    expect(bearValley).toMatchObject({ route: 'SR-4', name: 'BEAR VALLEY', status: 'R-0', description: 'No chain controls are in effect at this time.' });
    expect(bearValley.updated).toMatch(/Z$/);
    expect(mammoth.name).not.toMatch(/_/);
  });

  it('drops a malformed record (a coordinate where the status code belongs) and anything out of service', () => {
    expect(normalizeChainControl(real.malformed)).toBeNull();
    expect(normalizeChainControl({ cc: { ...real.bearValley.cc, inService: 'false' } })).toBeNull();
    expect(normalizeChainControl(null)).toBeNull();
  });
});

describe('Caltrans chain controls, as a road report', () => {
  const provider = new CaltransRoadProvider({ apiBaseUrl: '' });

  it('reports chain law in Caltrans\' own words, attributed', async () => {
    proxy([withStatus(bearValley, 'R-2', R2)]);
    const result = await provider.getCorridorStatus('ca4-ebbetts', today);
    if (result.status !== 'ok') throw new Error(result.reason);
    expect(result.data).toMatchObject({ condition: 'chains-required', tractionLawInEffect: true, agency: 'Caltrans', reported: true });
    expect(result.data.summary).toContain('Chains or traction devices are required');
    expect(result.data.summary).toContain('SR-4, BEAR VALLEY');
  });

  it('says only "no chain controls" for R-0: never clear, dry or safe', async () => {
    proxy([bearValley]);
    const result = await provider.getCorridorStatus('ca4-ebbetts', today);
    if (result.status !== 'ok') throw new Error(result.reason);
    const text = describeRoadReport(result.data);
    expect(text).toBe('No chain controls are in effect at this time');
    expect(text).not.toMatch(/clear|safe|dry/i);
    expect(result.data.scope).toBe('Chain controls only. Closures are not included.');
  });

  it('never reads a seasonal pass gate beyond the ski area as a closure of the approach', async () => {
    proxy([bearValley, ebbettsClosed]);
    const result = await provider.getCorridorStatus('ca4-ebbetts', today);
    if (result.status !== 'ok') throw new Error(result.reason);
    expect(result.data.condition).not.toBe('closed');
    expect(result.data.closures).toEqual([]);
  });

  it('ignores truck-only controls for a car, and calls an escort a weather slowdown', async () => {
    proxy([withStatus(bearValley, 'R-1 MODIFIED', 'Trucks and vehicles pulling trailers require chains.')]);
    const trucks = await provider.getCorridorStatus('ca4-ebbetts', today);
    if (trucks.status !== 'ok') throw new Error('expected a report');
    expect(trucks.data.condition).toBe('clear');
    proxy([withStatus(bearValley, 'ESC', 'The California Highway Patrol is escorting all traffic due to weather conditions.')]);
    clearProviderCaches();
    const escort = await provider.getCorridorStatus('ca4-ebbetts', today);
    if (escort.status !== 'ok') throw new Error('expected a report');
    expect(escort.data).toMatchObject({ condition: 'snow-packed', tractionLawInEffect: false });
    expect(escort.data.summary).toContain('escorting all traffic');
  });

  it('matches by route and by the ski approach: a point on another road or elsewhere on the route is not this corridor\'s', async () => {
    proxy([withStatus(mammoth, 'R-2', R2), withStatus({ ...bearValley, lat: 38.0 }, 'R-3', 'No exceptions.')]);
    expect((await provider.getCorridorStatus('ca4-ebbetts', today)).status).toBe('unavailable');
    clearProviderCaches();
    proxy([withStatus(mammoth, 'R-2', R2)]);
    const eastern = await provider.getCorridorStatus('us395-eastern-sierra', today);
    expect(eastern.status === 'ok' && eastern.data.condition).toBe('chains-required');
  });

  it('is unavailable, not clear, when its district did not answer, for a future day, or off its map', async () => {
    proxy([bearValley], [10]);
    expect((await provider.getCorridorStatus('ca4-ebbetts', today)).status).toBe('unavailable');
    expect((await provider.getCorridorStatus('ca4-ebbetts', makeContext('2026-12-13', TODAY, at(6)))).status).toBe('unavailable');
    expect((await provider.getCorridorStatus('mt-baldy-road', today)).status).toBe('unavailable');
  });
});

describe('road reports, one agency per corridor, each failing alone', () => {
  const status = (agency: string): RoadStatus => ({ corridorId: 'x', condition: 'clear', closures: [], tractionLawInEffect: false, sourceTimestamp: '2026-12-12T13:00:00Z', source: agency, agency, reported: true });
  const answering = (id: string, agency: string): RoadConditionProvider => ({ id, getCorridorStatus: async () => ({ status: 'ok', data: status(agency), provenance: { source: 'live', observation: 'observed', confidence: 'high', provider: id, horizonDays: 0 } }) });
  const throwing: RoadConditionProvider = { id: 'caltrans', getCorridorStatus: async () => { throw new Error('socket hang up'); } };

  it('asks CDOT for Colorado and Caltrans for California, and a broken agency breaks only its own corridors', async () => {
    const reports = new RoadReportsProvider({ cdot: answering('cotrip', 'CDOT'), caltrans: throwing });
    const colorado = await reports.getCorridorStatus('i70-west', today);
    expect(colorado.status === 'ok' && colorado.data.agency).toBe('CDOT');
    const california = await reports.getCorridorStatus('i80-donner', today);
    expect(california).toMatchObject({ status: 'unavailable', provider: 'caltrans' });
  });

  it('says Utah is not connected rather than reporting anything there', async () => {
    const reports = new RoadReportsProvider({ cdot: answering('cotrip', 'CDOT'), caltrans: answering('caltrans', 'Caltrans') });
    const utah = await reports.getCorridorStatus('ut210-little-cottonwood', today);
    expect(utah).toMatchObject({ status: 'unavailable', reason: 'Utah road reports (UDOT) are not connected yet.' });
  });

  it('keeps ranking on the plain estimate when the road agency is down, and the plan says so', async () => {
    const down: RoadConditionProvider = { id: 'caltrans', getCorridorStatus: async () => unavailable('caltrans', 'Caltrans did not answer for this part of the state just now.') };
    const registry = { ...createDemoRegistry(), traffic: new EstimateTrafficProvider(), roads: new RoadReportsProvider({ caltrans: down }) };
    const kirkwood = MOUNTAINS.find((m) => m.id === 'kirkwood')!;
    const plan = buildPlan(await loadDayInputs(registry, kirkwood, findOrigin('sacramento'), today));
    expect(plan.departure).not.toBeNull();
    expect(plan.roadReport).toBeNull();
    expect(plan.roadReportNote).toBe('Caltrans did not answer for this part of the state just now.');
  });

  it('lengthens a California estimate under Caltrans chain law, and names Caltrans on the plan', async () => {
    const kirkwood = MOUNTAINS.find((m) => m.id === 'kirkwood')!;
    const origin = findOrigin('sacramento');
    const plain = buildPlan(await loadDayInputs({ ...createDemoRegistry(), traffic: new EstimateTrafficProvider(), roads: new RoadReportsProvider({}) }, kirkwood, origin, today));
    const carson = normalizeChainControl({ cc: { ...real.bearValley.cc, location: { ...real.bearValley.cc.location, route: 'SR-88', latitude: '38.69', longitude: '-120.07', locationName: 'KIRKWOOD' } } })!;
    proxy([withStatus(carson, 'R-2', R2)]);
    const registry = { ...createDemoRegistry(), traffic: new EstimateTrafficProvider(), roads: new RoadReportsProvider({ caltrans: new CaltransRoadProvider({ apiBaseUrl: '' }) }) };
    const chained = buildPlan(await loadDayInputs(registry, kirkwood, origin, today));
    expect(chained.roadReport).toMatchObject({ agency: 'Caltrans', condition: 'chains-required' });
    expect(chained.departure!.driveMinutes).toBeGreaterThan(plain.departure!.driveMinutes);
  });
});
