import type { RoadCondition } from './conditions';

/**
 * Road conditions are reported by *corridor* (I-70, US-40, ...), not by
 * mountain — a closure at the Eisenhower Tunnel affects every mountain behind
 * it at once, which is exactly why this is a separate authority from the
 * per-route `TravelCurve.roadCondition` a traffic provider infers from
 * inflated durations. A routing API can tell you a road is slow; it usually
 * cannot tell you *why*, or that it is closed outright. This is the source
 * that can.
 */
export interface RoadClosure {
  description: string;
  location: string;
  /** The highway it is on, as the agency names it, when the report says: "I-70". */
  road?: string;
  /** The one direction that is shut: "east", "west". Absent when both are, or when the report does not say. */
  direction?: string;
  /** ISO 8601. */
  startedAt: string;
  /** ISO 8601, when known. */
  expectedClearBy?: string;
}

export interface RoadStatus {
  corridorId: string;
  condition: RoadCondition;
  closures: RoadClosure[];
  /** True traction-law / chain-law in effect, distinct from a generic "snow-packed" read. */
  tractionLawInEffect: boolean;
  /** When the source last updated this record, ISO 8601. */
  sourceTimestamp: string;
  source: string;
  /** The agency that reported it, named wherever the report is shown: "CDOT", "Caltrans". */
  agency?: string;
  /**
   * Whether the agency reported anything on this corridor. False means the feed answered and named
   * nothing here: "nothing reported", which is weaker than a report of good roads, and never "clear".
   */
  reported?: boolean;
  /** When the agency last updated the reading that decided `condition`, ISO 8601. */
  reportedAt?: string;
  /** Share of the drive's reported miles that are snow-packed, icy or under a chain law, 0..1, when the report has miles. */
  snowPackedShare?: number;
  /** `ROAD_DELAY_FACTOR` averaged over those miles, so one icy section does not slow the whole drive. */
  delayFactor?: number;
  /** The agency's own words for the governing report, when it publishes some (Caltrans does). */
  summary?: string | null;
  /** What the report does not cover, said beside it: e.g. Caltrans chain controls say nothing about closures. */
  scope?: string | null;
  /** The agency's own public page for this information, linked beside the report. */
  sourceUrl?: string;
  /** That page's own name, used as the link text: "COtrip", "Caltrans QuickMap", "UDOT Traffic". */
  sourceName?: string;
}

/**
 * A road report in plain words, attributed and never stronger than the report: a missing chain law is
 * "no chain law reported", never "clear" or "safe". The agency is named by the caller.
 */
export function describeRoadReport(status: RoadStatus): string {
  if (status.closures.length > 0 || status.condition === 'closed') {
    return status.closures.length > 1 ? `${status.closures.length} closures reported` : 'Closure reported';
  }
  if (status.summary) return status.summary.replace(/\.$/, '');
  if (status.condition === 'chains-required') return status.tractionLawInEffect ? 'Chain or traction law in effect' : 'Chains required';
  if (status.tractionLawInEffect) return 'Traction law in effect';
  if (status.condition === 'snow-packed') return 'Snow-packed roads reported';
  if (status.condition === 'wet') return 'Wet roads reported';
  return status.reported === false ? 'Nothing reported on this route right now' : 'No chain law or closure reported';
}

/**
 * How much of a route's authored storm penalty a road condition costs: none on clear pavement, all of
 * it on snow-packed roads, more under chain law. One table for the demo traffic model and for the
 * live route estimate, so a storm slows both the same way.
 */
export const ROAD_DELAY_FACTOR: Record<RoadCondition, number> = {
  clear: 0,
  wet: 0.35,
  'snow-packed': 1,
  'chains-required': 1.7,
  closed: 3,
};

/** A corridor a closure or traction law makes impassable for the day. */
export const isImpassable = (status: RoadStatus): boolean => status.condition === 'closed';
