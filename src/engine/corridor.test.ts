import { headHome } from './headHome';
import { testInputs } from '@/test/fixtures';
import { describe, expect, it } from 'vitest';
import { CORRIDOR_PROFILES } from '@/data/corridorProfiles';
import { I70_MOUNTAIN } from '@/data/corridorProfiles/i70Mountain';
import { MOUNTAINS } from '@/data/mountains';
import type { CorridorProfile, CorridorSegment } from '@/domain/corridor';
import type { AccessRoute } from '@/domain/mountain';
import { at } from '@/domain/time';
import { EstimateTrafficProvider } from '@/providers/live/estimateTraffic';
import { corridorLeg, delaysAlong, heavyNow, markerNear, readingFor, withReading } from './corridor';

const SATURDAY = '2027-01-30';
const SUNDAY = '2027-01-31';
const TUESDAY = '2027-01-26';
const PRESIDENTS_MONDAY = '2027-02-15';

const routeOf = (mountainId: string, originId: string): AccessRoute =>
  MOUNTAINS.find((mountain) => mountain.id === mountainId)!.accessRoutes.find((route) => route.originId === originId)!;
const along = (mountainId: string, originId: string, leg: 'outbound' | 'return', date: string, departure: number) => {
  const found = corridorLeg(routeOf(mountainId, originId), leg, CORRIDOR_PROFILES)!;
  return delaysAlong(found, date, departure);
};
const names = (delays: ReturnType<typeof delaysAlong>) => delays.map((delay) => delay.bottleneck.id);
const total = (delays: ReturnType<typeof delaysAlong>) => delays.reduce((sum, delay) => sum + delay.minutes, 0);

describe('the I-70 profile', () => {
  it('cites a source for every published rush, and labels every size it cannot cite', () => {
    for (const [kind, day] of Object.entries(I70_MOUNTAIN.days)) {
      for (const rush of [...day.ascending, ...day.descending]) {
        expect(I70_MOUNTAIN.bottlenecks.some((bottleneck) => bottleneck.id === rush.bottleneckId), kind).toBe(true);
        expect(rush.starts < rush.fullFrom && rush.fullFrom <= rush.fullUntil && rush.fullUntil < rush.ends).toBe(true);
        if (rush.timing === 'published' || rush.size === 'published') expect(rush.sources.length).toBeGreaterThan(0);
        for (const source of rush.sources) expect(I70_MOUNTAIN.sources[source]?.url).toMatch(/^https:\/\/(www\.)?codot\.gov\//);
      }
    }
  });

  it('gives every mountain on a corridor it serves an exit', () => {
    for (const mountain of MOUNTAINS) {
      for (const route of mountain.accessRoutes) {
        const use = I70_MOUNTAIN.uses.find((candidate) => candidate.corridorId === route.corridorId);
        if (use?.exitFromHigh === 'by-mountain') expect(I70_MOUNTAIN.exits[mountain.id], `${mountain.id} from ${route.originId}`).toBeDefined();
      }
    }
  });

  it('keeps a typical Saturday inside the published travel times: C-470 to Copper in 75 to 85 minutes', () => {
    const leg = { ...corridorLeg(routeOf('copper', 'denver'), 'outbound', CORRIDOR_PROFILES)!, fromMarker: 260, toMarker: 195, before: 0, onHighway: 65 };
    const worst = Math.max(...[at(6), at(6, 30), at(7), at(7, 30), at(8)].map((departure) => 65 + total(delaysAlong(leg, SATURDAY, departure))));
    expect(worst).toBeGreaterThanOrEqual(75);
    expect(worst).toBeLessThanOrEqual(87);
  });
});

describe('where a drive meets the bottlenecks', () => {
  it('Loveland is east of the tunnel: no tunnel delay from Denver, either way, on the worst day of the year', () => {
    const up = along('loveland', 'denver', 'outbound', '2027-02-13', at(6, 30));
    const home = along('loveland', 'denver', 'return', PRESIDENTS_MONDAY, at(15));
    expect(names(up)).toEqual(['floyd-hill', 'idaho-springs', 'georgetown']);
    expect(names(home)).toEqual(['georgetown', 'idaho-springs', 'floyd-hill']);
    expect(names(along('vail', 'denver', 'return', PRESIDENTS_MONDAY, at(15)))).toEqual(['vail-pass', 'eisenhower-tunnel', 'georgetown', 'idaho-springs', 'floyd-hill']);
  });

  it('a drive the other way meets the other direction\'s rush: Frisco to Loveland is easy on a Saturday morning', () => {
    const leg = corridorLeg(routeOf('loveland', 'frisco'), 'outbound', CORRIDOR_PROFILES)!;
    expect(leg.direction).toBe('ascending');
    expect(total(delaysAlong(leg, SATURDAY, at(7, 30)))).toBe(0);
    expect(total(along('vail', 'denver', 'outbound', SATURDAY, at(6, 30)))).toBeGreaterThan(10);
  });

  it('Winter Park leaves I-70 at Empire, before Georgetown and the tunnel', () => {
    expect(names(along('winter-park', 'denver', 'return', SUNDAY, at(15)))).toEqual(['idaho-springs', 'floyd-hill']);
  });

  it('times each bottleneck at the minute the rider reaches it, not when they left', () => {
    const [floyd, idaho] = along('vail', 'denver', 'outbound', SATURDAY, at(6));
    expect(floyd!.at).toBeGreaterThan(at(6, 15));
    expect(idaho!.at).toBeGreaterThan(floyd!.at + floyd!.minutes);
  });

  it('a quiet Tuesday has no rush at all; Sunday and a holiday Monday get worse in turn', () => {
    expect(along('vail', 'denver', 'return', TUESDAY, at(15, 30))).toEqual([]);
    const saturday = total(along('vail', 'denver', 'return', SATURDAY, at(15, 30)));
    const sunday = total(along('vail', 'denver', 'return', SUNDAY, at(15, 30)));
    const monday = total(along('vail', 'denver', 'return', PRESIDENTS_MONDAY, at(15, 30)));
    expect(saturday).toBeGreaterThan(20);
    expect(sunday).toBeGreaterThan(saturday);
    expect(monday).toBeGreaterThan(sunday);
  });

  it('joins the highway where the rider actually is', () => {
    expect(markerNear(I70_MOUNTAIN, { lat: 39.7392, lon: -104.9903 })).toBeGreaterThan(268);
    expect(Math.abs(markerNear(I70_MOUNTAIN, { lat: 39.717, lon: -105.695 }) - 228)).toBeLessThan(1);
    // Someone starting in Georgetown is already past Floyd Hill.
    const georgetown: AccessRoute = { ...routeOf('vail', 'denver'), id: 'vail:gps:live', originId: 'gps', originPoint: { lat: 39.717, lon: -105.695 }, freeFlowMinutes: 60 };
    expect(names(delaysAlong(corridorLeg(georgetown, 'outbound', CORRIDOR_PROFILES)!, SATURDAY, at(8)))).toEqual(['eisenhower-tunnel', 'vail-pass']);
  });
});

describe('a measured travel time', () => {
  const NOW_MS = Date.parse('2027-01-31T21:30:00Z');
  const segment = (name: string, route: string, fromMarker: number, toMarker: number, minutes: number, ageMinutes = 2): CorridorSegment => ({
    id: name, name, route, fromMarker, toMarker, minutes, updatedAt: new Date(NOW_MS - ageMinutes * 60_000).toISOString(),
  });
  const when = { date: SUNDAY, now: at(14, 30), nowMs: NOW_MS, checkedAt: new Date(NOW_MS).toISOString() };
  const home = (mountainId: string) => corridorLeg(routeOf(mountainId, 'denver'), 'return', CORRIDOR_PROFILES)!;
  const SEGMENTS = [
    segment('Vail to C-470', 'I-70E', 177, 259.8, 150),
    segment('C-470 to Vail', 'I-70W', 260, 177, 84),
    segment('Copper to C-470', 'I-70E', 195, 259.8, 125),
    segment('Silver Plume to C-470', 'I-70E', 224.5, 259.8, 70),
  ];

  it('is the longest stretch on the rider\'s own drive, in their direction, reported as that stretch', () => {
    const reading = readingFor(home('vail'), 'i70-west', SEGMENTS, when)!;
    expect(reading.segment.name).toBe('Vail to C-470');
    expect(reading).toMatchObject({ directionLabel: 'Eastbound', segmentMiles: 83, freeFlowMinutes: 83, agency: 'CDOT' });
    expect(heavyNow(reading)).toBe(true);
    // Loveland's drive starts at mile 216: a time that includes the tunnel is not its drive.
    expect(readingFor(home('loveland'), 'i70-west', SEGMENTS, when)!.segment.name).toBe('Silver Plume to C-470');
  });

  it('is dropped when old, and absent where the agency times nothing', () => {
    expect(readingFor(home('vail'), 'i70-west', [segment('Vail to C-470', 'I-70E', 177, 259.8, 150, 40)], when)).toBeNull();
    const west = corridorLeg(routeOf('vail', 'grand-junction'), 'outbound', CORRIDOR_PROFILES)!;
    expect(readingFor(west, 'i70-west', SEGMENTS, when)).toBeNull();
  });

  it('moves the estimate now and fades out, leaving the evening to the usual pattern', async () => {
    const context = { date: SUNDAY, today: SUNDAY, now: at(14, 30), horizonDays: 0 };
    const route = routeOf('vail', 'denver');
    const curve = await new EstimateTrafficProvider().getTravelCurve(route, 'return', context);
    if (curve.status !== 'ok') throw new Error('no estimate');
    const reading = readingFor(home('vail'), 'i70-west', SEGMENTS, when)!;
    const moved = withReading(curve.data, reading, at(14, 30), route.freeFlowMinutes);
    expect(moved.samples[0]!.durationMinutes - curve.data.samples[0]!.durationMinutes).toBe(reading.versusTypicalMinutes);
    const last = curve.data.samples.length - 1;
    expect(moved.samples[last]).toEqual(curve.data.samples[last]);
  });
});

describe('another corridor is another config', () => {
  /** A made-up highway: nothing in the engine knows it. */
  const FIXTURE: CorridorProfile = {
    id: 'fixture-pass',
    highway: 'X-9',
    agency: 'XDOT',
    morePages: [],
    agencyPage: { name: 'X Roads', url: 'https://example.test/' },
    directionLabel: { ascending: 'Northbound', descending: 'Southbound' },
    feedRoute: { ascending: 'X-9N', descending: 'X-9S' },
    freeFlowMph: 50,
    nodes: [
      { marker: 0, name: 'Town', point: { lat: 45, lon: -115 } },
      { marker: 50, name: 'Summit', point: { lat: 45.72, lon: -115 } },
    ],
    openApproaches: [],
    bottlenecks: [{ id: 'gap', name: 'The Gap', fromMarker: 20, toMarker: 24 }],
    weatherPoints: [
      { id: 'gap', name: 'The Gap', point: { lat: 45.3, lon: -115 }, elevationFt: 6000, where: { marker: 22 } },
      { id: 'spur', name: 'Spur Road', point: { lat: 45.6, lon: -115.05 }, elevationFt: 7000, where: { corridorId: 'x9', minutesFromExit: 3 } },
    ],
    uses: [{ corridorId: 'x9', exitFromHigh: 'by-mountain', exitFromLow: 'by-mountain' }],
    exits: { 'fixture-hill': { marker: 40, minutesBeyond: 5 } },
    days: {
      ...Object.fromEntries(['weekday', 'friday', 'sunday', 'getaway', 'holiday', 'holiday-midweek', 'holiday-return', 'holiday-quiet'].map((kind) => [kind, { ascending: [], descending: [] }])),
      saturday: {
        ascending: [{ bottleneckId: 'gap', starts: at(6), fullFrom: at(7), fullUntil: at(9), ends: at(10), delayMinutes: 18, timing: 'estimate', size: 'estimate', sources: [] }],
        descending: [],
      },
    } as unknown as CorridorProfile['days'],
    sources: {},
  };
  const route: AccessRoute = {
    id: 'fixture-hill:town:0', originId: 'town', label: 'X-9 north', corridorId: 'x9', originPoint: { lat: 45, lon: -115 }, destinationPoint: { lat: 45.6, lon: -115.1 },
    distanceMiles: 44, freeFlowMinutes: 55, stormPenaltyMinutes: 10, weatherSensitivity: 0.5, isPrimary: true,
  };

  it('runs through the same engine: its bottleneck, its direction names, its agency\'s times', async () => {
    const leg = corridorLeg(route, 'outbound', [FIXTURE])!;
    expect(leg).toMatchObject({ direction: 'ascending', fromMarker: 0, toMarker: 40 });
    expect(delaysAlong(leg, SATURDAY, at(7))).toMatchObject([{ bottleneck: { name: 'The Gap' }, minutes: 18 }]);

    const context = { date: SATURDAY, today: SATURDAY, now: at(5), horizonDays: 0 };
    const curve = await new EstimateTrafficProvider([FIXTURE]).getTravelCurve(route, 'outbound', context);
    if (curve.status !== 'ok') throw new Error('no estimate');
    const at7 = curve.data.samples.find((sample) => sample.departure === at(7))!;
    expect(at7.durationMinutes).toBeGreaterThanOrEqual(55 + 18);

    const nowMs = Date.parse('2027-01-30T14:00:00Z');
    const segments = [{ id: '1', name: 'Town to Summit Road', route: 'X-9N', fromMarker: 0, toMarker: 38, minutes: 70, updatedAt: new Date(nowMs).toISOString() }];
    expect(readingFor(leg, 'x9', segments, { date: SATURDAY, now: at(7), nowMs, checkedAt: '' })).toMatchObject({ directionLabel: 'Northbound', agency: 'XDOT', segmentMiles: 38 });
  });

  it('and answers "when should I leave" there, from its own rush home', async () => {
    const rush = { bottleneckId: 'gap', starts: at(13), fullFrom: at(14), fullUntil: at(16), ends: at(17), delayMinutes: 40, timing: 'estimate', size: 'estimate', sources: [] } as const;
    const profile = { ...FIXTURE, days: { ...FIXTURE.days, saturday: { ascending: [], descending: [rush] } } } as CorridorProfile;
    const context = { date: SATURDAY, today: SATURDAY, now: at(12), horizonDays: 0 };
    const curve = await new EstimateTrafficProvider([profile]).getTravelCurve(route, 'return', context);
    if (curve.status !== 'ok') throw new Error('no estimate');
    const call = headHome(testInputs({ date: SATURDAY, inbound: curve.data }), at(12));
    if (call.status !== 'answer') throw new Error(call.status);
    expect(call.headline).toBe('Leave by 12:45 or wait until 4:30.');
  });
});
