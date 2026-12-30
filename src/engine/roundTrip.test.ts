import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS } from '@/data/origins';
import type { CorridorSegment } from '@/domain/corridor';
import type { DateKey } from '@/domain/dates';
import { describeRoadReport } from '@/domain/road';
import { at, type MinuteOfDay } from '@/domain/time';
import { createDemoRegistry } from '@/providers/demo';
import { CdotTravelTimesProvider } from '@/providers/live/cdotTravelTimes';
import { CotripRoadProvider, type RoadEvent } from '@/providers/live/cotripRoad';
import { EstimateTrafficProvider } from '@/providers/live/estimateTraffic';
import type { ProviderRegistry } from '@/providers/types';
import { loadDayInputs, makeContext } from './inputs';
import { buildPlan, stayOrGo } from './plan';

/**
 * Whole days on the live road and traffic providers, with only the network
 * replaced: what the rider is told when CDOT is up, down, or has closed the road.
 */
const DENVER = ORIGINS.find((origin) => origin.id === 'denver')!;
const mountain = (id: string) => MOUNTAINS.find((candidate) => candidate.id === id)!;
const NOW_MS = Date.parse('2027-01-31T21:30:00Z');

const eastbound = (name: string, fromMarker: number, minutes: number): CorridorSegment => ({
  id: name, name, route: 'I-70E', fromMarker, toMarker: 259.8, minutes, updatedAt: new Date(NOW_MS - 120_000).toISOString(),
});
const QUIET = [eastbound('Vail to C-470', 177, 84), eastbound('Silver Plume to C-470', 224.5, 36)];
const JAMMED = [eastbound('Vail to C-470', 177, 165), eastbound('Silver Plume to C-470', 224.5, 90)];

/** A closure as CDOT words and places it: the exits either side of the tunnel. */
const tunnelClosed: RoadEvent = {
  kind: 'incident', routeName: 'I-70W', type: 'Road Closure', description: 'Road closed between Exit 205 - Silverthorne and Exit 216 - Loveland Pass.', direction: 'west', startMarker: 205, endMarker: 216,
};
const floydHillClosed: RoadEvent = { ...tunnelClosed, description: 'Road closed between Exit 243 and Exit 248.', startMarker: 243, endMarker: 248 };

let host = 0;
function world({ events = [], segments = QUIET }: { events?: RoadEvent[] | 'down'; segments?: CorridorSegment[] | 'down' } = {}): ProviderRegistry {
  // A host of its own per world: the providers share one response cache.
  const apiBaseUrl = `https://proxy-${(host += 1)}.test`;
  vi.stubGlobal('fetch', async (url: string) => {
    const body = String(url).includes('/api/travel-times')
      ? segments !== 'down' && { segments, checkedAt: new Date(NOW_MS).toISOString() }
      : events !== 'down' && { events, feeds: { roadConditions: true, incidents: true }, sourceTimestamp: new Date(NOW_MS).toISOString() };
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response('{"error":"down"}', { status: 502 });
  });
  return {
    ...createDemoRegistry(),
    roads: new CotripRoadProvider({ apiBaseUrl }),
    traffic: new EstimateTrafficProvider(),
    corridorTimes: new CdotTravelTimesProvider({ apiBaseUrl }),
  };
}

const planFor = async (registry: ProviderRegistry, id: string, date: DateKey, now: MinuteOfDay, today: DateKey = date) => {
  const inputs = await loadDayInputs(registry, mountain(id), DENVER, makeContext(date, today, now));
  return { inputs, plan: buildPlan(inputs) };
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW_MS, toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const SATURDAY = '2027-01-30';
const SUNDAY = '2027-01-31';
const TUESDAY = '2027-01-26';
const PRESIDENTS_MONDAY = '2027-02-15';

describe('the round trip, day by day', () => {
  it('powder Saturday: the drive up has its rush, and leaving early is how the plan beats it', async () => {
    const { inputs, plan } = await planFor(world(), 'vail', SATURDAY, at(4, 30));
    if (inputs.outbound.status !== 'ok') throw new Error('no drive');
    const worst = Math.max(...inputs.outbound.data.samples.map((sample) => sample.durationMinutes));
    expect(worst - inputs.outbound.data.samples[0]!.durationMinutes).toBeGreaterThan(12);
    expect(plan.departure!.driveMinutes).toBeLessThan(worst);
  });

  it('Sunday afternoon with CDOT timing the road as jammed: says so now, for the stretch it covers', async () => {
    const { plan } = await planFor(world({ segments: JAMMED }), 'vail', SUNDAY, at(14, 30));
    expect(plan.highway!.return!.reading!.segment.name).toBe('Vail to C-470');
    const advice = stayOrGo(plan, at(14, 30));
    expect(advice.basis).toBe('live');
    expect(advice.detail).toContain('CDOT has Vail to C-470 at 2h45 right now');
  });

  it('Sunday afternoon with no measurement: only what is usual, tagged as the estimate', async () => {
    const { plan } = await planFor(world({ segments: 'down' }), 'vail', SUNDAY, at(14, 30));
    expect(plan.highway!.return!.reading).toBeNull();
    const advice = stayOrGo(plan, at(14, 30));
    expect(advice.basis).toBe('estimate');
    expect(`${advice.headline} ${advice.detail}`).not.toMatch(/right now|jammed|stacking|don't leave/i);
  });

  it('quiet Tuesday: nowhere to be slow, either way', async () => {
    const { plan } = await planFor(world(), 'vail', TUESDAY, at(5, 0));
    expect(plan.highway).toMatchObject({ outbound: { slowSpots: [] }, return: { slowSpots: [] } });
  });

  it('holiday Monday: a longer drive home than the Sunday before a normal week', async () => {
    const at3 = async (date: DateKey) => {
      const { inputs } = await planFor(world(), 'copper', date, at(5, 0));
      if (inputs.inbound.status !== 'ok') throw new Error('no drive');
      return inputs.inbound.data.samples.reduce((best, sample) => (Math.abs(sample.departure - at(15)) < Math.abs(best.departure - at(15)) ? sample : best)).durationMinutes;
    };
    expect(await at3(PRESIDENTS_MONDAY)).toBeGreaterThan(await at3(SUNDAY));
  });

  it('a planned day asks CDOT for nothing: now is not Saturday', async () => {
    const { inputs, plan } = await planFor(world({ segments: JAMMED, events: [tunnelClosed] }), 'vail', SATURDAY, at(10), TUESDAY);
    expect(inputs.corridorTimes ?? null).toBeNull();
    expect(plan.highway!.outbound!.reading).toBeNull();
    expect(inputs.closedCorridors).toEqual([]);
  });
});

describe('a closure takes out the drives that cross it, and only those', () => {
  const reachable = async (events: RoadEvent[], id: string) => {
    const { inputs } = await planFor(world({ events }), id, SATURDAY, at(5));
    return { open: inputs.outbound.status === 'ok', closed: inputs.closedCorridors };
  };

  it('the tunnel: Vail and Copper are cut off, Loveland and Winter Park are not', async () => {
    expect(await reachable([tunnelClosed], 'vail')).toEqual({ open: false, closed: ['I-70'] });
    expect((await reachable([tunnelClosed], 'copper')).open).toBe(false);
    expect(await reachable([tunnelClosed], 'loveland')).toEqual({ open: true, closed: [] });
    expect((await reachable([tunnelClosed], 'winter-park')).open).toBe(true);
  });

  it('Floyd Hill: Winter Park is behind it too, and the road named is I-70', async () => {
    expect(await reachable([floydHillClosed], 'winter-park')).toEqual({ open: false, closed: ['I-70'] });
    expect((await reachable([floydHillClosed], 'loveland')).open).toBe(false);
  });
});

describe('feeds down', () => {
  it('CDOT down: the plan stands on the estimate and says the road report is missing', async () => {
    const { inputs, plan } = await planFor(world({ events: 'down', segments: 'down' }), 'copper', SUNDAY, at(6));
    expect(plan.departure).not.toBeNull();
    expect(plan.travelBasis).toBe('estimate');
    expect(inputs.primaryRoadStatus!.status).toBe('unavailable');
    expect(plan.dataSources.find((source) => source.label === 'Highway times')).toMatchObject({ status: 'unavailable' });
  });

  it('a road report that names nothing here is "nothing reported", never clear', async () => {
    const { inputs } = await planFor(world({ events: [] }), 'copper', SUNDAY, at(6));
    if (inputs.primaryRoadStatus?.status !== 'ok') throw new Error('expected a report');
    expect(describeRoadReport(inputs.primaryRoadStatus.data)).toBe('Nothing reported on this route right now');
  });

  it('every travel feed down: no drive times, no advice to leave or stay, no error', async () => {
    const down = async () => {
      throw new Error('down');
    };
    const { plan } = await planFor({ ...world({ events: 'down', segments: 'down' }), traffic: { id: 'dead', getTravelCurve: down } }, 'copper', SUNDAY, at(14));
    expect(plan.travelBasis).toBe('none');
    expect(plan.departure).toBeNull();
    expect(plan.return).toBeNull();
  });
});
