/**
 * The travel outlook: how the drive looks for delay and conditions, each way.
 *
 * It is never a claim that a road is safe or open. `unknown` is a state of its
 * own and never quietly becomes `favorable`.
 */
export type OutlookState = 'favorable' | 'elevated' | 'high' | 'avoid' | 'unknown';

/** What a statement about the drive rests on. */
export type EvidenceKind = 'live' | 'forecast' | 'typical' | 'unavailable';

export type DriveDirection = 'outbound' | 'return';

/** One thing known (or not known) about one direction of the drive. */
export interface OutlookSignal {
  about: 'closure' | 'alert' | 'roads' | 'weather' | 'traffic';
  /** What it says about the drive. Null when it says nothing either way: a feed that is down, or a report of nothing. */
  state: Exclude<OutlookState, 'unknown'> | null;
  kind: EvidenceKind;
  /** Who says so: "CDOT", "NWS", "Open-Meteo". */
  source: string;
  /** When the source reported or was read, ISO 8601. Null for a pattern, which has no time. */
  asOf: string | null;
  /** One plain sentence. */
  text: string;
}

export interface LegOutlook {
  direction: DriveDirection;
  state: OutlookState;
  /** The signal that decided it, whose sentence is the reason. */
  because: OutlookSignal;
  /** Everything looked at, the deciding signal first. */
  signals: OutlookSignal[];
}

export interface TravelOutlook {
  /** The worse of the two directions. */
  state: OutlookState;
  /** The direction that governs, or 'both' when they read the same. */
  governs: DriveDirection | 'both';
  because: OutlookSignal;
  outbound: LegOutlook;
  return: LegOutlook;
}

export const OUTLOOK_LABEL: Record<OutlookState, string> = {
  favorable: 'Favorable',
  elevated: 'Elevated risk',
  high: 'High risk',
  avoid: 'Avoid travel',
  unknown: 'Not enough data',
};

export const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  live: 'Live',
  forecast: 'Forecast',
  typical: 'Typical pattern',
  unavailable: 'Unavailable',
};

const WHERE = { outbound: 'on the way up', return: 'on the way home', both: 'both ways' } as const;

/** "Elevated risk on the way home". */
export const outlookTitle = (outlook: Pick<TravelOutlook, 'state' | 'governs'>): string =>
  `${OUTLOOK_LABEL[outlook.state]} ${outlook.state === 'unknown' ? (outlook.governs === 'both' ? 'for the drive' : outlook.governs === 'return' ? 'for the way home' : 'for the way up') : WHERE[outlook.governs]}`;
