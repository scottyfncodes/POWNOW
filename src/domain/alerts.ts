/**
 * Official weather alerts (NWS in the US). These *supplement* the normalized
 * forecast so the product can say "Winter Storm Warning until 6 PM" in the
 * skier's own words. The weighted score never reads them; `engine/risks.ts`
 * does, and a warning that compromises the mountain itself (blizzard, high
 * wind, extreme cold) caps the score as a serious risk.
 */
export type AlertSeverity = 'extreme' | 'severe' | 'moderate' | 'minor' | 'unknown';

export interface WeatherAlert {
  id: string;
  event: string;
  headline: string;
  severity: AlertSeverity;
  /** ISO 8601. */
  effective: string;
  /** ISO 8601. */
  expires: string;
  areaDesc: string;
  source: string;
  /** The warning's own sentence telling people not to travel, or that they may not be able to. Absent when it says neither. */
  travel?: { advice: 'against' | 'impossible'; words: string };
}

const SEVERITY_RANK: Record<AlertSeverity, number> = {
  extreme: 4,
  severe: 3,
  moderate: 2,
  minor: 1,
  unknown: 0,
};

/** The single most-worth-mentioning alert, if any. */
export function mostSevere(alerts: WeatherAlert[]): WeatherAlert | null {
  if (alerts.length === 0) return null;
  return alerts.reduce((worst, alert) =>
    SEVERITY_RANK[alert.severity] > SEVERITY_RANK[worst.severity] ? alert : worst,
  );
}
