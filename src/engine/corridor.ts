import type { Bottleneck, CorridorProfile, CorridorReading, CorridorSegment, CorridorUse, EvidenceBasis, MarkerDirection, RoadStretch, Rush } from '@/domain/corridor';
import type { TravelCurve } from '@/domain/conditions';
import type { DateKey } from '@/domain/dates';
import type { AccessRoute, GeoPoint } from '@/domain/mountain';
import { clamp, clamp01, type MinuteOfDay, type Minutes } from '@/domain/time';
import { trafficDay } from '@/domain/trafficDay';
import { sampleCurve } from '@/lib/curve';

/**
 * Where a drive meets a corridor's bottlenecks, and what each one usually
 * costs at the minute the rider gets there. Everything about a particular
 * highway is in its `CorridorProfile`; nothing here names a road.
 */
export interface CorridorLeg {
  profile: CorridorProfile;
  direction: MarkerDirection;
  /** Where the rider joins and leaves the highway, in the direction of travel. */
  fromMarker: number;
  toMarker: number;
  /** Free-flow minutes before the highway, on it, and after it. Together they are the route's free-flow time. */
  before: Minutes;
  onHighway: Minutes;
  after: Minutes;
}

export interface BottleneckDelay {
  bottleneck: Bottleneck;
  /** When the rider reaches it. */
  at: MinuteOfDay;
  minutes: number;
  timing: EvidenceBasis;
  size: EvidenceBasis;
  sources: readonly string[];
}

const middle = (span: { fromMarker: number; toMarker: number }) => (span.fromMarker + span.toMarker) / 2;

/** The nearest place on the highway to a point, as a mile marker: where a rider starting there joins it. */
export function markerNear(profile: CorridorProfile, point: GeoPoint): number {
  // A flat projection is good to well under a mile at this scale.
  const lonScale = Math.cos((point.lat * Math.PI) / 180);
  let best = { marker: profile.nodes[0]!.marker, distance: Infinity };
  for (let i = 1; i < profile.nodes.length; i += 1) {
    const a = profile.nodes[i - 1]!;
    const b = profile.nodes[i]!;
    const [ax, ay] = [(a.point.lon - point.lon) * lonScale, a.point.lat - point.lat];
    const [bx, by] = [(b.point.lon - point.lon) * lonScale, b.point.lat - point.lat];
    const [dx, dy] = [bx - ax, by - ay];
    const t = clamp01(-(ax * dx + ay * dy) / (dx * dx + dy * dy || 1));
    const distance = Math.hypot(ax + t * dx, ay + t * dy);
    if (distance < best.distance) best = { marker: a.marker + (b.marker - a.marker) * t, distance };
  }
  return best.marker;
}

const exitMarker = (profile: CorridorProfile, use: CorridorUse, mountainId: string, fromHigh: boolean): number | null => {
  const rule = fromHigh ? use.exitFromHigh : use.exitFromLow;
  if (rule !== 'by-mountain') return rule;
  const exit = profile.exits[mountainId];
  if (!exit) return null;
  return fromHigh ? exit.marker : (exit.fromLow ?? exit.marker);
};

const mountainIdOf = (route: AccessRoute): string => route.id.split(':')[0] ?? '';

/** The part of a route driven on a modelled highway, or null when it uses none. */
export function corridorLeg(
  route: AccessRoute,
  leg: 'outbound' | 'return',
  profiles: readonly CorridorProfile[],
): CorridorLeg | null {
  for (const profile of profiles) {
    const use = profile.uses.find((candidate) => candidate.corridorId === route.corridorId);
    if (!use || use.exceptOrigins?.includes(route.originId)) continue;
    const mountainId = mountainIdOf(route);
    const entry = markerNear(profile, route.originPoint);
    // Which side the rider comes from decides the exit, so ask for the exit first as if from the high end.
    const high = exitMarker(profile, use, mountainId, true);
    const fromHigh = high !== null && entry > high;
    const exit = fromHigh ? high : exitMarker(profile, use, mountainId, false);
    if (exit === null || Math.abs(entry - exit) < 1) continue;

    const beyond = Math.min(profile.exits[mountainId]?.minutesBeyond ?? 0, route.freeFlowMinutes);
    const onHighway = Math.min((Math.abs(entry - exit) / profile.freeFlowMph) * 60, route.freeFlowMinutes - beyond);
    const approach = Math.max(0, route.freeFlowMinutes - beyond - onHighway);
    const outbound = leg === 'outbound';
    const [fromMarker, toMarker] = outbound ? [entry, exit] : [exit, entry];
    return {
      profile,
      direction: toMarker > fromMarker ? 'ascending' : 'descending',
      fromMarker,
      toMarker,
      before: outbound ? approach : beyond,
      onHighway,
      after: outbound ? beyond : approach,
    };
  }
  return null;
}

const inside = (marker: number, a: number, b: number) => marker > Math.min(a, b) && marker < Math.max(a, b);

/**
 * How far inside its ends a drive's stretch is read. CDOT names a tunnel closure from the exits either side
 * of it ("Exit 216 to Exit 205"), and exit 216 is where the drive to Loveland leaves the highway: touching
 * the end of the stretch is not being on it.
 */
const STRETCH_INSET_MILES = 0.5;
/** About three miles either side of the line between two known points. */
const BOUNDS_PAD_DEGREES = 0.05;

/** The piece of the highway this leg drives, for the road report to be read against. */
export function stretchOf(leg: CorridorLeg): RoadStretch {
  const { nodes, highway } = leg.profile;
  const low = Math.min(leg.fromMarker, leg.toMarker) + STRETCH_INSET_MILES;
  const high = Math.max(leg.fromMarker, leg.toMarker) - STRETCH_INSET_MILES;
  const first = Math.max(0, nodes.findIndex((node) => node.marker > low) - 1);
  const after = nodes.findIndex((node) => node.marker >= high);
  const span = nodes.slice(first, after === -1 ? undefined : after + 1).map((node) => node.point);
  const lats = span.map((point) => point.lat);
  const lons = span.map((point) => point.lon);
  return {
    highway,
    markers: [low, high],
    bounds: [
      Math.min(...lats) - BOUNDS_PAD_DEGREES,
      Math.min(...lons) - BOUNDS_PAD_DEGREES,
      Math.max(...lats) + BOUNDS_PAD_DEGREES,
      Math.max(...lons) + BOUNDS_PAD_DEGREES,
    ],
  };
}

/** A forecast point on this drive, and how far along it is as a share of the free-flow time. */
export interface DriveStop {
  id: string;
  name: string;
  share: number;
}

/** The profile's weather points this drive passes, in the order it passes them. */
export function stopsAlong(leg: CorridorLeg, route: AccessRoute, direction: 'outbound' | 'return'): DriveStop[] {
  const { profile, fromMarker, toMarker, before, onHighway, after } = leg;
  const total = before + onHighway + after;
  if (total <= 0) return [];
  return profile.weatherPoints
    .flatMap(({ id, name, where }) => {
      if ('marker' in where) {
        if (!inside(where.marker, fromMarker, toMarker)) return [];
        return [{ id, name, share: (before + (Math.abs(where.marker - fromMarker) / Math.abs(toMarker - fromMarker)) * onHighway) / total }];
      }
      const beyond = direction === 'outbound' ? after : before;
      if (where.corridorId !== route.corridorId || where.minutesFromExit >= beyond) return [];
      return [{ id, name, share: (direction === 'outbound' ? before + onHighway + where.minutesFromExit : before - where.minutesFromExit) / total }];
    })
    .sort((a, b) => a.share - b.share);
}

/** What one rush costs at a clock time at the bottleneck. */
export const rushAt = (rush: Rush, minute: MinuteOfDay): number =>
  rush.delayMinutes *
  sampleCurve(
    [
      { minute: rush.starts, value: 0 },
      { minute: rush.fullFrom, value: 1 },
      { minute: rush.fullUntil, value: 1 },
      { minute: rush.ends, value: 0 },
    ],
    minute,
  );

/** Every bottleneck the rider crosses, in order, each at the minute they reach it. */
export function delaysAlong(leg: CorridorLeg, date: DateKey, departure: MinuteOfDay): BottleneckDelay[] {
  const { profile, direction, fromMarker, toMarker } = leg;
  const rushes = profile.days[trafficDay(date).kind][direction];
  const miles = Math.abs(toMarker - fromMarker);
  const crossed = profile.bottlenecks
    .filter((bottleneck) => inside(middle(bottleneck), fromMarker, toMarker))
    .sort((a, b) => (direction === 'ascending' ? middle(a) - middle(b) : middle(b) - middle(a)));
  let lost = 0;
  return crossed.flatMap((bottleneck) => {
    const at = departure + leg.before + (Math.abs(middle(bottleneck) - fromMarker) / miles) * leg.onHighway + lost;
    const here = rushes
      .filter((rush) => rush.bottleneckId === bottleneck.id)
      .map((rush) => ({ rush, minutes: rushAt(rush, at) }))
      .sort((a, b) => b.minutes - a.minutes)[0];
    if (!here || here.minutes <= 0) return [];
    lost += here.minutes;
    return [{ bottleneck, at, minutes: here.minutes, timing: here.rush.timing, size: here.rush.size, sources: here.rush.sources }];
  });
}

/** Half as long again as an empty road is as bad as the app's scale goes: that much delay reads as 1. */
const FULL_CONGESTION_SHARE = 0.5;
export const congestionFor = (delay: Minutes, freeFlow: Minutes): number =>
  Math.round(clamp01(delay / (freeFlow * FULL_CONGESTION_SHARE || 1)) * 100) / 100;

/* ---------------------------------------------------- published travel times */

/** Older than this, an agency travel time describes a road that has moved on. */
export const READING_MAX_AGE_MINUTES = 20;
/** A stretch may start a little before the rider's own on-ramp and still be their drive. */
const EDGE_MILES = 2.5;
/** Shorter than this says too little about the drive to be worth showing. */
const MIN_STRETCH_MILES = 8;
/** What the road is doing now says less about it later: the difference fades to nothing over this long. */
export const READING_FADE_MINUTES = 90;

export const segmentDirection = (profile: CorridorProfile, segment: CorridorSegment): MarkerDirection | null => {
  const direction = segment.toMarker > segment.fromMarker ? 'ascending' : 'descending';
  return profile.feedRoute[direction] === segment.route ? direction : null;
};

/**
 * The published stretch that covers the most of this leg, with what it says.
 * Only a stretch that lies on the rider's own drive counts, and it is always
 * reported as that stretch: `segmentMiles` of the drive, never all of it.
 */
export function readingFor(
  leg: CorridorLeg,
  corridorId: string,
  segments: readonly CorridorSegment[],
  { date, now, nowMs, checkedAt }: { date: DateKey; now: MinuteOfDay; nowMs: number; checkedAt: string },
): CorridorReading | null {
  const { profile } = leg;
  const low = Math.min(leg.fromMarker, leg.toMarker) - EDGE_MILES;
  const highEnd = Math.max(leg.fromMarker, leg.toMarker) + EDGE_MILES;
  const best = segments
    .filter((segment) => {
      const age = (nowMs - Date.parse(segment.updatedAt)) / 60_000;
      return (
        segmentDirection(profile, segment) === leg.direction &&
        Math.min(segment.fromMarker, segment.toMarker) >= low &&
        Math.max(segment.fromMarker, segment.toMarker) <= highEnd &&
        age <= READING_MAX_AGE_MINUTES
      );
    })
    .map((segment) => ({ segment, miles: Math.abs(segment.toMarker - segment.fromMarker) }))
    .filter(({ miles }) => miles >= MIN_STRETCH_MILES)
    .sort((a, b) => b.miles - a.miles || Date.parse(b.segment.updatedAt) - Date.parse(a.segment.updatedAt))[0];
  if (!best) return null;

  const { segment, miles } = best;
  const freeFlow = (miles / profile.freeFlowMph) * 60;
  const usual = profile.days[trafficDay(date).kind][leg.direction]
    .filter((rush) => {
      const bottleneck = profile.bottlenecks.find((candidate) => candidate.id === rush.bottleneckId);
      return bottleneck !== undefined && inside(middle(bottleneck), segment.fromMarker, segment.toMarker);
    })
    .reduce((total, rush) => total + rushAt(rush, now), 0);
  return {
    corridorId,
    highway: profile.highway,
    agency: profile.agency,
    agencyPage: profile.agencyPage,
    directionLabel: profile.directionLabel[leg.direction],
    segment,
    segmentMiles: Math.round(miles),
    freeFlowMinutes: Math.round(freeFlow),
    versusTypicalMinutes: Math.round(segment.minutes - freeFlow - usual),
    checkedAt,
  };
}

/** Slow enough, on a live reading, to say in the present tense that traffic is heavy: a third longer than an empty road. */
export const HEAVY_NOW_RATIO = 1.33;
export const heavyNow = (reading: CorridorReading): boolean =>
  reading.segment.minutes >= reading.freeFlowMinutes * HEAVY_NOW_RATIO && reading.segment.minutes - reading.freeFlowMinutes >= 5;

/** How much of a reading still describes a drive that starts this many minutes from now. */
export const readingWeight = (minutesAhead: Minutes): number => clamp(1 - minutesAhead / READING_FADE_MINUTES, 0, 1);

/**
 * An estimated curve moved by what the agency measures right now: the whole
 * difference for a rider leaving this minute, fading out over the next
 * hour and a half, after which the usual pattern is all anyone has. The
 * result is still an estimate and stays labelled as one.
 */
export function withReading(curve: TravelCurve, reading: CorridorReading, now: MinuteOfDay, freeFlowMinutes: Minutes): TravelCurve {
  return {
    ...curve,
    samples: curve.samples.map((sample) => {
      const weight = readingWeight(sample.departure - now);
      if (weight === 0 || reading.versusTypicalMinutes === 0) return sample;
      const durationMinutes = Math.max(Math.round(freeFlowMinutes * 0.9), Math.round(sample.durationMinutes + reading.versusTypicalMinutes * weight));
      return { ...sample, durationMinutes, congestion: congestionFor(Math.max(0, durationMinutes - freeFlowMinutes), freeFlowMinutes) };
    }),
  };
}
