import type { TrafficDayKind } from './trafficDay';
import type { GeoPoint } from './mountain';
import type { MinuteOfDay, Minutes } from './time';

/**
 * A ski highway described as data: where it slows down, when, in which
 * direction, and what published evidence says so. `engine/corridor.ts` reads
 * it and knows no road by name, so a second corridor is a second config
 * (`data/corridorProfiles/`), never an engine change.
 *
 * Direction is by mile marker, because that is how the agencies report it:
 * `ascending` is the way the markers count up (eastbound on I-70).
 */
export type MarkerDirection = 'ascending' | 'descending';

export interface CorridorSource {
  title: string;
  url: string;
  /** What this source says that the config uses, in one line. */
  says: string;
}

/** `published`: read from a cited source. `estimate`: POW NOW's own figure, always labelled as one. */
export type EvidenceBasis = 'published' | 'estimate';

export interface Bottleneck {
  id: string;
  name: string;
  fromMarker: number;
  toMarker: number;
}

/** One rush at one bottleneck: nothing before `starts`, full delay between `fullFrom` and `fullUntil`, nothing after `ends`. */
export interface Rush {
  bottleneckId: string;
  /** Clock time at the bottleneck itself, not at the rider's door. */
  starts: MinuteOfDay;
  fullFrom: MinuteOfDay;
  fullUntil: MinuteOfDay;
  ends: MinuteOfDay;
  /** Extra minutes over free flow at the height of it. */
  delayMinutes: Minutes;
  /** Where the hours come from. */
  timing: EvidenceBasis;
  /** Where the size of the delay comes from. */
  size: EvidenceBasis;
  /** Keys into the profile's `sources`. Empty only when both are estimates. */
  sources: readonly string[];
}

export type RushProfile = Record<MarkerDirection, readonly Rush[]>;

export interface CorridorNode {
  marker: number;
  name: string;
  point: GeoPoint;
}

/** Which of the app's route corridors drive this highway, and where they leave it. */
export interface CorridorUse {
  corridorId: string;
  /** Exit marker for a mountain reached from the high-marker end; `null` when that route never uses the highway. */
  exitFromHigh: number | 'by-mountain' | null;
  exitFromLow: number | 'by-mountain' | null;
  /** Starting cities whose authored route on this corridor skips the highway. */
  exceptOrigins?: readonly string[];
}

/**
 * A place on the drive whose own forecast is worth reading. On the highway it is a mile marker; on the
 * road beyond, it is minutes from the highway exit, for routes on one of the app's corridors.
 */
export interface DriveWeatherPoint {
  id: string;
  /** As it reads after "at": "Vail Pass", "the west side of the Eisenhower Tunnel". */
  name: string;
  point: GeoPoint;
  elevationFt: number;
  where: { marker: number } | { corridorId: string; minutesFromExit: Minutes };
}

export interface CorridorProfile {
  id: string;
  /** "I-70", as a rider says it. */
  highway: string;
  agency: string;
  /** The agency's own public page, linked beside anything it reported. */
  agencyPage: { name: string; url: string };
  /** Other people's pages about this highway, linked and never read. */
  morePages: readonly { name: string; url: string }[];
  directionLabel: Record<MarkerDirection, string>;
  /** The highway's name in the agency's travel-time feed, by direction. */
  feedRoute: Record<MarkerDirection, string>;
  freeFlowMph: number;
  /** Points along the highway, in marker order. */
  nodes: readonly CorridorNode[];
  /** Stretches other fast roads run straight to, low marker first. Anywhere else it is reached over mountain roads. */
  openApproaches: readonly (readonly [number, number])[];
  bottlenecks: readonly Bottleneck[];
  weatherPoints: readonly DriveWeatherPoint[];
  uses: readonly CorridorUse[];
  /** Each mountain's exit, and the minutes from there to the lot. */
  exits: Record<string, { marker: number; fromLow?: number; minutesBeyond: number }>;
  /** Rushes by kind of day. A direction with none has no published or expected rush that day. */
  days: Record<TrafficDayKind, RushProfile>;
  sources: Record<string, CorridorSource>;
}

/** One travel time an agency published for one stretch of highway. Never a door-to-door drive. */
export interface CorridorSegment {
  id: string;
  /** The stretch as the agency names it: "Vail to C-470". */
  name: string;
  /** The feed's own route code, direction included: "I-70W". */
  route: string;
  fromMarker: number;
  toMarker: number;
  minutes: Minutes;
  /** When the agency last updated it, ISO 8601. */
  updatedAt: string;
}

/** The published stretch that best covers one leg of a rider's drive, and what it says. */
export interface CorridorReading {
  corridorId: string;
  highway: string;
  agency: string;
  agencyPage: { name: string; url: string };
  directionLabel: string;
  segment: CorridorSegment;
  segmentMiles: number;
  /** What the same stretch takes with no traffic. */
  freeFlowMinutes: Minutes;
  /** Minutes over (or under) what the typical pattern expects there at this hour. */
  versusTypicalMinutes: Minutes;
  /** When POW NOW fetched it, ISO 8601. */
  checkedAt: string;
}

/**
 * The piece of a highway one route actually drives, for asking what is reported on it. A tunnel closure
 * is on the way to Vail and not on the way to Loveland, though both are "I-70 west".
 */
export interface RoadStretch {
  highway: string;
  /** Low marker first. */
  markers: [number, number];
  /** [south, west, north, east], for reports that carry a place on the map and no marker. */
  bounds: [number, number, number, number];
}
