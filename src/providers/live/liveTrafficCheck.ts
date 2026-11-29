import type { SkiDayPlan } from '@/domain/plan';
import { timeZoneForPoint } from '@/lib/geo';
import { describeBatchFailure, TRAFFIC_NOTES } from './googleRoutesTraffic';

/**
 * "Check live traffic": one request to the proxy (`POST /api/live-check`), sent
 * only when a rider taps. The proxy holds the Google key and today's budget;
 * this side never sees either. The answer is shown and then dropped: nothing
 * Google returns is stored here (Maps Platform ToS 3.2.3(b)).
 */
export interface LiveDrive {
  mountainId: string;
  /** Google's traffic-aware drive time, in minutes. */
  durationMinutes: number;
  /** When the drive was timed to leave: the planned departure, or null for "leaving now". */
  departure: string | null;
}

export type LiveCheckResult = { status: 'ok'; drives: LiveDrive[]; checkedAt: string } | { status: 'unavailable'; reason: string };

/** Why a check came back empty, in the app's own words. Never Google's text. */
export const LIVE_CHECK_NOTES = {
  ...TRAFFIC_NOTES,
  cooldown: 'You just checked. Live traffic can be checked again in a few minutes.',
  off: "Live traffic isn't available on this server.",
} as const;

interface LiveCheckAnswer {
  drives?: ({ durationMinutes?: number; departure?: string | null } | null)[];
  checkedAt?: string;
  upstream?: { kind?: string };
}

const TIMEOUT_MS = 28_000;

export async function checkLiveTraffic(apiBaseUrl: string, plans: SkiDayPlan[]): Promise<LiveCheckResult> {
  const checkable = plans.filter((plan) => plan.routeEnds && plan.departure);
  if (checkable.length === 0) return { status: 'unavailable', reason: LIVE_CHECK_NOTES.down };
  const body = JSON.stringify({
    routes: checkable.map((plan) => ({
      origin: plan.routeEnds!.origin,
      destination: plan.routeEnds!.destination,
      minute: plan.departure!.departure,
      timeZone: timeZoneForPoint(plan.routeEnds!.destination),
    })),
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}/api/live-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: controller.signal,
    });
  } catch {
    return { status: 'unavailable', reason: LIVE_CHECK_NOTES.slow };
  } finally {
    clearTimeout(timer);
  }

  let answer: LiveCheckAnswer | null = null;
  try {
    answer = (await response.json()) as LiveCheckAnswer;
  } catch {
    // Unreadable: described from the status alone.
  }
  const kind = answer?.upstream?.kind;
  if (kind === 'rider_cooldown') return { status: 'unavailable', reason: LIVE_CHECK_NOTES.cooldown };
  if (kind === 'not_configured') return { status: 'unavailable', reason: LIVE_CHECK_NOTES.off };
  if (!response.ok || !Array.isArray(answer?.drives) || answer.drives.length !== checkable.length) {
    return { status: 'unavailable', reason: describeBatchFailure(response.status, answer) };
  }

  const drives = answer.drives.flatMap((drive, i) =>
    drive && typeof drive.durationMinutes === 'number' && Number.isFinite(drive.durationMinutes)
      ? [{ mountainId: checkable[i]!.mountain.id, durationMinutes: drive.durationMinutes, departure: drive.departure ?? null }]
      : [],
  );
  if (drives.length === 0) return { status: 'unavailable', reason: LIVE_CHECK_NOTES.down };
  return { status: 'ok', drives, checkedAt: answer.checkedAt ?? new Date().toISOString() };
}
