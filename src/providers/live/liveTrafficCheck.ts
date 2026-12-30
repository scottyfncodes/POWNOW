import type { GeoPoint } from '@/domain/mountain';
import type { SkiDayPlan } from '@/domain/plan';
import type { MinuteOfDay } from '@/domain/time';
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

/**
 * Whether a check could get an answer right now. Google has refused this app for weeks at a time, and a button that
 * can only fail costs more trust than no button. No answer to this counts as no.
 */
export async function liveTrafficAvailable(apiBaseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${apiBaseUrl}/api/live-check`);
    return response.ok && ((await response.json()) as { available?: unknown }).available === true;
  } catch {
    return false;
  }
}

interface LiveCheckAnswer {
  drives?: ({ durationMinutes?: number; departure?: string | null } | null)[];
  checkedAt?: string;
  upstream?: { kind?: string };
}

const TIMEOUT_MS = 28_000;

export async function checkLiveTraffic(apiBaseUrl: string, plans: SkiDayPlan[]): Promise<LiveCheckResult> {
  const checkable = plans.filter((plan) => plan.routeEnds && plan.departure);
  const asked = await ask(
    apiBaseUrl,
    checkable.map((plan) => ({
      origin: plan.routeEnds!.origin,
      destination: plan.routeEnds!.destination,
      minute: plan.departure!.departure,
      timeZone: timeZoneForPoint(plan.routeEnds!.destination),
    })),
  );
  if (asked.status !== 'ok') return asked;
  const drives = asked.drives.flatMap((drive, i) => (drive ? [{ mountainId: checkable[i]!.mountain.id, ...drive }] : []));
  return { ...asked, drives };
}

/** One drive home: `minute` is null for leaving now, and otherwise the later time Google was asked to predict. */
export interface HomeDrive {
  minute: MinuteOfDay | null;
  durationMinutes: number;
}
export type HomeCheckResult = { status: 'ok'; drives: HomeDrive[]; checkedAt: string } | { status: 'unavailable'; reason: string };

/** The most later departures one check asks about: with now, three calls, the most the proxy allows. */
export const HOME_CHECK_LATER = 2;

/** The drive home leaving now and at up to two later times. Shown, then dropped, like every answer here. */
export async function checkTrafficHome(apiBaseUrl: string, mountain: GeoPoint, home: GeoPoint, later: readonly MinuteOfDay[]): Promise<HomeCheckResult> {
  const minutes = [null, ...later.slice(0, HOME_CHECK_LATER)];
  const asked = await ask(
    apiBaseUrl,
    minutes.map((minute) => ({ origin: mountain, destination: home, ...(minute !== null && { minute }), timeZone: timeZoneForPoint(mountain) })),
  );
  if (asked.status !== 'ok') return asked;
  const drives = asked.drives.flatMap((drive, i): HomeDrive[] => {
    if (!drive) return [];
    // A time that slipped into the past was timed as leaving now, and now is already here.
    const minute = minutes[i]!;
    return minute !== null && drive.departure === null ? [] : [{ minute, durationMinutes: drive.durationMinutes }];
  });
  return { ...asked, drives };
}

interface AskedRoute {
  origin: GeoPoint;
  destination: GeoPoint;
  minute?: MinuteOfDay;
  timeZone: string;
}
type Asked = { status: 'ok'; drives: ({ durationMinutes: number; departure: string | null } | null)[]; checkedAt: string } | { status: 'unavailable'; reason: string };

/** Ask the proxy about these drives; the answers line up with them, null where Google gave none. */
async function ask(apiBaseUrl: string, routes: AskedRoute[]): Promise<Asked> {
  if (routes.length === 0) return { status: 'unavailable', reason: LIVE_CHECK_NOTES.down };
  const body = JSON.stringify({ routes });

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
  if (!response.ok || !Array.isArray(answer?.drives) || answer.drives.length !== routes.length) {
    return { status: 'unavailable', reason: describeBatchFailure(response.status, answer) };
  }

  const drives = answer.drives.map((drive) =>
    drive && typeof drive.durationMinutes === 'number' && Number.isFinite(drive.durationMinutes)
      ? { durationMinutes: drive.durationMinutes, departure: drive.departure ?? null }
      : null,
  );
  if (drives.every((drive) => drive === null)) return { status: 'unavailable', reason: LIVE_CHECK_NOTES.down };
  return { status: 'ok', drives, checkedAt: answer.checkedAt ?? new Date().toISOString() };
}
