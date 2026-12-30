import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MOUNTAINS } from '@/data/mountains';
import { ORIGINS } from '@/data/origins';
import type { CorridorSegment } from '@/domain/corridor';
import type { DateKey } from '@/domain/dates';
import { describeRoadReport } from '@/domain/road';
import { at, HOUR, minuteRange, type MinuteOfDay } from '@/domain/time';
import type { DriveHour } from '@/domain/driveWeather';
import { outlookTitle } from '@/domain/outlook';
import { ok } from '@/domain/provenance';
import { createDemoRegistry } from '@/providers/demo';
import { CdotTravelTimesProvider } from '@/providers/live/cdotTravelTimes';
import { CotripRoadProvider, type RoadEvent } from '@/providers/live/cotripRoad';
import { EstimateTrafficProvider } from '@/providers/live/estimateTraffic';
import type { ProviderRegistry } from '@/providers/types';
import { loadDayInputs, makeContext } from './inputs';
import { testInputs, testMountain, testTravel, testWeather } from '@/test/fixtures';
import { roundTripEdge } from './explain';
import { headHome } from './headHome';
import { legOutlook } from './outlook';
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

/** The whole corridor under one sky: the road's points and the mountain's own hours. */
function under(registry: ProviderRegistry, snowfallIn: (from: MinuteOfDay) => number, gustMph = 10): ProviderRegistry {
  const { weather } = registry;
  const hours: DriveHour[] = minuteRange(0, at(23), HOUR).map((from) => ({ from, snowfallIn: snowfallIn(from), gustMph, visibilityMiles: 10 }));
  return {
    ...registry,
    alerts: { id: 'quiet', getAlerts: async () => ok([], CHECKED), getAlertsAt: async () => ok([], CHECKED) },
    weather: {
      ...weather,
      id: weather.id,
      getMountainWeather: async (place, context) => {
        const result = await weather.getMountainWeather(place, context);
        if (result.status !== 'ok') return result;
        return { ...result, data: { ...result.data, hourly: result.data.hourly.map((hour) => ({ ...hour, snowfallIn: snowfallIn(hour.minute - HOUR) })) } };
      },
      getDriveWeather: async (points) => ok(Object.fromEntries(points.map((point) => [point.id, hours])), CHECKED),
    },
  };
}
const CHECKED = { source: 'live', observation: 'forecast', confidence: 'high', provider: 'stub', horizonDays: 0, fetchedAt: new Date(NOW_MS).toISOString() } as const;
const dry = () => 0;

describe('the outlook, day by day', () => {
  it('powder Saturday: heavy snow on the passes at dawn is a high risk on the way up, from the forecast', async () => {
    const { plan } = await planFor(under(world(), (from) => (from < at(11) ? 1.2 : 0)), 'vail', SATURDAY, at(4, 30), TUESDAY);
    expect(plan.outlook.outbound).toMatchObject({ state: 'high', because: { kind: 'forecast' } });
    expect(plan.score.risks.map((risk) => risk.key)).toContain('travel');
  });

  it('Sunday afternoon return, jammed: high risk from what CDOT is measuring, not from a pattern', async () => {
    const { inputs } = await planFor(under(world({ segments: JAMMED }), dry), 'vail', SUNDAY, at(14, 30));
    const leaving = legOutlook(inputs, 'return', { departure: at(14, 30), driveMinutes: 170 });
    expect(leaving).toMatchObject({ state: 'high', because: { about: 'traffic', kind: 'live', source: 'CDOT' } });
    expect(leaving.because.text).toContain('Vail to C-470');
  });

  it('Sunday afternoon return, planned from the morning: elevated at most, and says usually', async () => {
    const { inputs } = await planFor(under(world({ segments: JAMMED }), dry), 'vail', SUNDAY, at(5));
    const leaving = legOutlook(inputs, 'return', { departure: at(15), driveMinutes: 130 });
    expect(leaving).toMatchObject({ state: 'elevated', because: { about: 'traffic', kind: 'typical' } });
    expect(leaving.because.text).toMatch(/^Usually \d+ minutes slower/);
  });

  it('quiet Tuesday, dry: favorable both ways, resting on the forecast', async () => {
    const { plan } = await planFor(under(world(), dry), 'vail', TUESDAY, at(5));
    expect(outlookTitle(plan.outlook)).toBe('Favorable both ways');
    expect(plan.outlook.because.kind).toBe('forecast');
  });

  it('holiday Monday: the usual rush home is named as a pattern', async () => {
    const { inputs } = await planFor(under(world(), dry), 'copper', PRESIDENTS_MONDAY, at(5), SUNDAY);
    expect(inputs.horizonDays).toBeGreaterThan(5);
    expect(legOutlook(inputs, 'return', { departure: at(14), driveMinutes: 130 }).because).toMatchObject({ kind: 'typical' });
  });

  it('a storm at 2 PM: the drive up is fine, and the plan is home before it', async () => {
    const { inputs, plan } = await planFor(under(world(), (from) => (from >= at(14) ? 1.4 : 0)), 'vail', TUESDAY, at(5));
    expect(plan.outlook.outbound.state).toBe('favorable');
    expect(plan.return!.departure + plan.return!.driveMinutes / 2).toBeLessThan(at(14, 30));
    expect(legOutlook(inputs, 'return', { departure: at(15), driveMinutes: 110 }).state).toBe('high');
  });

  it('that storm slows the afternoon drive home and not the morning drive up', async () => {
    const minutes = async (registry: ProviderRegistry) => {
      const { inputs } = await planFor(registry, 'vail', TUESDAY, at(5));
      if (inputs.outbound.status !== 'ok' || inputs.inbound.status !== 'ok') throw new Error('no drive');
      const near = (samples: typeof inputs.inbound.data.samples, minute: number) => samples.reduce((a, b) => (Math.abs(b.departure - minute) < Math.abs(a.departure - minute) ? b : a)).durationMinutes;
      return { up: near(inputs.outbound.data.samples, at(6)), home: near(inputs.inbound.data.samples, at(16)) };
    };
    const [clearSky, storm] = [await minutes(under(world(), dry)), await minutes(under(world(), (from) => (from >= at(14) ? 1.4 : 0)))];
    expect(storm.up).toBe(clearSky.up);
    expect(storm.home).toBeGreaterThan(clearSky.home + 5);
  });

  it('tunnel closed westbound: avoid travel up to Vail, and nothing said about Loveland', async () => {
    const registry = () => under(world({ events: [tunnelClosed] }), dry);
    const vail = await planFor(registry(), 'vail', SATURDAY, at(5));
    expect(vail.plan.outlook.outbound).toMatchObject({ state: 'avoid', because: { about: 'closure', kind: 'live' } });
    expect((await planFor(registry(), 'loveland', SATURDAY, at(5))).plan.outlook.outbound.state).not.toBe('avoid');
  });

  it('tunnel closed eastbound only: you can get up there, and the way home carries the warning', async () => {
    const eastboundOnly: RoadEvent = { ...tunnelClosed, routeName: 'I-70E', direction: 'east' };
    const { inputs, plan } = await planFor(under(world({ events: [eastboundOnly] }), dry), 'vail', TUESDAY, at(6));
    expect(plan.departure).not.toBeNull();
    expect(plan.outlook.outbound.state).not.toBe('avoid');
    expect(plan.outlook).toMatchObject({ state: 'high', governs: 'return', because: { about: 'closure' } });
    expect(plan.score.raw).toBeLessThanOrEqual(64);
    expect(legOutlook(inputs, 'return', { departure: at(7), driveMinutes: 100 }).state).toBe('avoid');
  });

  it('CDOT down: the forecast still reads the road, and the missing report is said', async () => {
    const { plan } = await planFor(under(world({ events: 'down', segments: 'down' }), dry), 'vail', TUESDAY, at(5, 30));
    expect(plan.outlook.state).toBe('favorable');
    expect(plan.outlook.outbound.signals).toContainEqual(expect.objectContaining({ about: 'roads', kind: 'unavailable' }));
  });

  it('every travel feed down: not enough data, never favorable', async () => {
    const down = async () => {
      throw new Error('down');
    };
    const registry = world({ events: 'down', segments: 'down' });
    const { plan } = await planFor(
      { ...registry, traffic: { id: 'dead', getTravelCurve: down }, weather: { ...registry.weather, id: 'dead', getMountainWeather: down, getDriveWeather: down }, alerts: { id: 'dead', getAlerts: down, getAlertsAt: down } },
      'copper', SUNDAY, at(5),
    );
    expect(plan.outlook).toMatchObject({ state: 'unknown', outbound: { state: 'unknown' }, return: { state: 'unknown' } });
  });
});

describe('less snow and a better round trip', () => {
  /** Two of the same mountain, telling apart only by overnight snow and the drive. */
  const day = (name: string, freshIn: number, driveMinutes: number) =>
    buildPlan(
      testInputs({
        mountain: testMountain({ id: name.toLowerCase(), name }),
        weather: testWeather({ overnightSnowIn: freshIn }),
        outbound: testTravel({ direction: 'outbound', duration: () => driveMinutes }),
        inbound: testTravel({ direction: 'return', duration: () => driveMinutes }),
      }),
    );

  it('a little less snow and a much shorter drive wins, and says why in one line', () => {
    const near = day('Near', 5, 75);
    const far = day('Far', 6, 150);
    expect(near.score.raw).toBeGreaterThan(far.score.raw);
    expect(roundTripEdge(near, [far])).toBe('1 inch less than Far, about 2h30 less driving.');
  });

  it('the most snow is not worth a bad road home: same minutes, and the calmer drive wins', () => {
    const calm = { snowfallIn: 0, gustMph: 10, visibilityMiles: 10 };
    const over = (name: string, freshIn: number, homeward: Partial<typeof calm>) =>
      buildPlan({
        ...testInputs({
          mountain: testMountain({ id: name.toLowerCase(), name }),
          weather: testWeather({ overnightSnowIn: freshIn }),
          outbound: testTravel({ direction: 'outbound', duration: () => 100 }),
          inbound: testTravel({ direction: 'return', duration: () => 100 }),
        }),
        drive: {
          legs: { outbound: { leg: null, stops: [{ id: 'pass', name: 'The Pass', share: 0.5 }] }, return: { leg: null, stops: [{ id: 'pass', name: 'The Pass', share: 0.5 }] } },
          closed: { outbound: null, return: null },
          detour: { outbound: null, return: null },
          hours: { pass: minuteRange(0, at(23), HOUR).map((from) => ({ from, ...calm, ...(from >= at(11) ? homeward : {}) })) },
          alerts: {},
          weather: null,
        },
      });
    const quiet = over('Quiet', 8, {});
    const snowier = over('Snowier', 10, { snowfallIn: 0.5 });
    expect(snowier.outlook.return.state).toBe('elevated');
    expect(quiet.score.raw).toBeGreaterThan(snowier.score.raw);
    expect(roundTripEdge(quiet, [snowier])).toBe('2 inches less than Snowier, without its risk on the road home.');
  });

  it('a big snow lead still wins when the drives are nearly the same', () => {
    const near = day('Near', 2, 90);
    const far = day('Far', 14, 100);
    expect(far.score.raw).toBeGreaterThan(near.score.raw);
    expect(roundTripEdge(far, [near])).toBeNull();
  });

  it('is not claimed for a pick with as much snow, or a saving nobody would notice', () => {
    expect(roundTripEdge(day('Near', 6, 75), [day('Far', 6, 150)])).toBeNull();
    expect(roundTripEdge(day('Near', 4, 90), [day('Far', 8, 96)])).toBeNull();
  });
});

describe('Keystone or Vail, a Saturday on I-70', () => {
  const withSnow = (inches: number): ProviderRegistry => {
    const registry = under(world(), dry);
    const { weather } = registry;
    return { ...registry, weather: { id: weather.id, getDriveWeather: weather.getDriveWeather, getMountainWeather: async () => ok(testWeather({ overnightSnowIn: inches }), CHECKED) } };
  };
  const plan = async (id: string, inches: number) => (await planFor(withSnow(inches), id, SATURDAY, at(4, 30), TUESDAY)).plan;

  it('10 inches at Keystone beats 14 at Vail, and the line says what was traded', async () => {
    const [keystone, vail] = [await plan('keystone', 10), await plan('vail', 14)];
    expect(keystone.score.raw).toBeGreaterThan(vail.score.raw);
    expect(roundTripEdge(keystone, [vail])).toMatch(/^4 inches less than Vail, about \d+ minutes less driving\.$/);
  });

  it('3 inches at Keystone loses to 13 at Vail', async () => {
    expect((await plan('vail', 13)).score.raw).toBeGreaterThan((await plan('keystone', 3)).score.raw);
  });
});

describe("I'm at the mountain: when should I leave?", () => {
  /** The answer with no plan behind it, as the page asks for it. */
  const ask = async (registry: ProviderRegistry, id: string, date: DateKey, now: MinuteOfDay) =>
    headHome(await loadDayInputs(registry, mountain(id), DENVER, makeContext(date, date, now)), now);

  const answer = async (registry: ProviderRegistry, id: string, date: DateKey, now: MinuteOfDay) => {
    const call = await ask(registry, id, date, now);
    if (call.status !== 'answer') throw new Error(`expected an answer, got ${call.status}`);
    return call;
  };
  const eastboundClosed: RoadEvent = { ...tunnelClosed, routeName: 'I-70E', direction: 'east' };
  const stormFrom = (start: MinuteOfDay, end: MinuteOfDay) => (from: MinuteOfDay) => (from >= start && from < end ? 1.4 : 0);

  it('powder Saturday at noon: a time to leave by, a time to wait for, and home as a range for each', async () => {
    const call = await answer(under(world(), dry), 'vail', SATURDAY, at(12));
    expect(call.headline).toMatch(/^Leave by \d+:\d\d or wait until \d+:\d\d\.$/);
    for (const time of [call.now, call.best!.time, call.other!.time, call.avoid!.worst]) {
      expect(time.home[1] - time.home[0]).toBeGreaterThanOrEqual(10);
      expect(time.home.every((minute) => minute % 5 === 0)).toBe(true);
      expect(time.home[0]).toBeLessThan(time.departure + time.driveMinutes);
      expect(time.home[1]).toBeGreaterThan(time.departure + time.driveMinutes);
    }
    // The window to avoid is bounded by the two times on offer.
    expect([call.avoid!.from, call.avoid!.until]).toEqual([call.best!.time.departure, call.other!.time.departure]);
    expect(call.later).toEqual([call.avoid!.from, call.avoid!.until]);
  });

  it('Sunday afternoon, jammed: leads with what CDOT is timing, tagged live, and still says leaving gets you home sooner', async () => {
    const call = await answer(under(world({ segments: JAMMED }), dry), 'vail', SUNDAY, at(14, 30));
    expect(call.headline).toMatch(/^Wait until \d+:\d\d if you can\.$/);
    expect(call).toMatchObject({ evidence: 'live', now: { basis: 'live' }, best: { time: { basis: 'typical' } } });
    expect(call.detail).toContain('CDOT has Vail to C-470 at 2h45');
    expect(call.detail).toContain('home sooner');
  });

  it('a page left open does not go on calling an old measurement live', async () => {
    const inputs = await loadDayInputs(under(world({ segments: JAMMED }), dry), mountain('vail'), DENVER, makeContext(SUNDAY, SUNDAY, at(14, 30)));
    vi.setSystemTime(NOW_MS + 30 * 60_000);
    expect(headHome(inputs, at(15))).toMatchObject({ now: { basis: 'typical' }, evidence: 'typical' });
  });

  it('Sunday with nobody timing the road: never asks for a long wait to save a few minutes', async () => {
    const call = await answer(under(world({ events: 'down', segments: 'down' }), dry), 'vail', SUNDAY, at(12));
    expect(call.headline).toMatch(/^Leave now or wait until/);
    expect(call).toMatchObject({ evidence: 'typical', now: { basis: 'typical' } });
    expect(call.detail).toContain('usually');
  });

  it('quiet Tuesday: any time will do, and nothing is dressed up as a window', async () => {
    const call = await answer(under(world(), dry), 'vail', TUESDAY, at(13));
    expect(call).toMatchObject({ headline: "Leave when you're done.", best: null, avoid: null, concerns: [] });
  });

  it('holiday Monday: the rush home runs later than on an ordinary Sunday', async () => {
    const until = async (date: DateKey) => (await answer(under(world(), dry), 'copper', date, at(11))).avoid!.until!;
    expect(await until(PRESIDENTS_MONDAY)).toBeGreaterThan(await until(SUNDAY));
  });

  it('a storm at 2 PM: leave before it reaches the drive, with the snow as the reason and the forecast as the source', async () => {
    const call = await answer(under(world(), stormFrom(at(14), at(18))), 'vail', TUESDAY, at(12));
    expect(call.headline).toMatch(/^Leave by 12:\d\d or wait until/);
    expect(call).toMatchObject({ evidence: 'forecast', concerns: [{ about: 'weather', state: 'high' }] });
    expect(call.detail).toMatch(/snow an hour .+ around 2:00 PM/);
  });

  it('a second storm behind the rush: waiting is offered only for as long as it holds', async () => {
    const evening = (from: MinuteOfDay) => stormFrom(at(14), at(15))(from) + stormFrom(at(20), at(24))(from);
    const call = await answer(under(world(), evening), 'vail', TUESDAY, at(12));
    const wait = [call.best, call.other].find((option) => option && option.time.departure > at(14))!;
    expect(wait.when).toMatch(/^\d+:\d\d to .+ PM$|^At /);
  });

  it('the storm is already here: wait, and leaving now is not called an option', async () => {
    const call = await answer(under(world(), stormFrom(at(14), at(18))), 'vail', TUESDAY, at(15));
    expect(call.headline).toMatch(/^Wait until \d+:\d\d\.$/);
    expect(call.avoid!.from).toBeNull();
  });

  it('it never lets up: says so rather than picking a least bad time', async () => {
    const call = await answer(under(world(), () => 1.4), 'vail', TUESDAY, at(15));
    expect(call).toMatchObject({ headline: 'No easy time left tonight.', best: null, other: null });
  });

  it('the tunnel is closed: that is the whole answer at Vail, and Loveland still gets a time', async () => {
    const registry = () => under(world({ events: [eastboundClosed] }), dry);
    expect(await ask(registry(), 'vail', SUNDAY, at(14))).toEqual({
      status: 'closed', road: 'I-70', because: expect.objectContaining({ about: 'closure', kind: 'live', source: 'CDOT' }),
    });
    expect((await answer(registry(), 'loveland', SUNDAY, at(12))).concerns).toEqual([]);
  });

  it('closed the other way only: the way home is still answered', async () => {
    expect((await ask(under(world({ events: [tunnelClosed] }), dry), 'vail', SUNDAY, at(14))).status).toBe('answer');
  });

  it('a warning that says not to travel comes before any time', async () => {
    const registry = under(world(), dry);
    const warning = { id: 'w', event: 'Blizzard Warning', headline: '', severity: 'Severe', effective: '2027-01-31T06:00:00-07:00', expires: '2027-01-31T22:00:00-07:00', travel: { advice: 'against', words: 'Travel should be restricted to emergencies only' } };
    const warned = { ...registry, alerts: { id: 'w', getAlerts: async () => ok([warning], CHECKED), getAlertsAt: async () => ok([], CHECKED) } } as unknown as ProviderRegistry;
    expect(await ask(warned, 'vail', SUNDAY, at(14))).toMatchObject({ status: 'warned', because: { source: 'NWS' } });
  });

  it('every travel feed down: no time is made up', async () => {
    const down = async () => {
      throw new Error('down');
    };
    const registry = { ...world({ events: 'down', segments: 'down' }), traffic: { id: 'dead', getTravelCurve: down } };
    expect(await ask(registry, 'copper', SUNDAY, at(14))).toMatchObject({ status: 'unknown' });
  });

  it('works at breakfast and after the last departure, and never calls a road safe or clear', async () => {
    const said = [];
    for (const now of [at(8), at(11), at(14), at(16, 45), at(18), at(21, 30)]) said.push(await answer(under(world(), dry), 'vail', SUNDAY, now));
    expect(said.at(-1)).toMatchObject({ later: [], avoid: null });
    expect(said.map((call) => `${call.headline} ${call.detail}`).join(' ')).not.toMatch(/\b(safe|clear|open)\b|—/i);
  });
});
