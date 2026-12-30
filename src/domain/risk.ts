/**
 * Something that could ruin a ski day, named in a skier's words.
 *
 * A risk is not a score factor. Factors are averaged; a risk is the kind of
 * fact a person needs to hear before they set an alarm, whatever the average
 * says. `serious` risks also cap the score (see `engine/scoring.ts`), so the
 * verdict can never read "WORTH IT." over a day the evidence says is
 * compromised. `caution` risks are shown but do not move the number beyond
 * what their factor already does.
 */
export type RiskSeverity = 'serious' | 'caution';

export type RiskKey = 'wind' | 'wind-holds' | 'alert' | 'roads' | 'upper-delay' | 'cold' | 'travel';

/** Where the evidence came from, so a warning is never stated without its source. */
export type RiskSource = 'forecast' | 'lift report' | 'NWS' | 'road report' | 'live traffic';

export interface DayRisk {
  key: RiskKey;
  severity: RiskSeverity;
  /** Short, for the watch-out line: "Severe wind up top". */
  title: string;
  /** One sentence with the numbers behind it. */
  detail: string;
  source: RiskSource;
  /** A lower cap than the one every serious risk brings, on the 0..100 scale. */
  ceiling?: number;
}

const SEVERITY_ORDER: Record<RiskSeverity, number> = { serious: 0, caution: 1 };

/** Serious first, then in the order they were found. */
export function sortRisks(risks: DayRisk[]): DayRisk[] {
  return risks
    .map((risk, index) => ({ risk, index }))
    .sort((a, b) => SEVERITY_ORDER[a.risk.severity] - SEVERITY_ORDER[b.risk.severity] || a.index - b.index)
    .map(({ risk }) => risk);
}

export const hasSeriousRisk = (risks: DayRisk[]): boolean => risks.some((risk) => risk.severity === 'serious');
