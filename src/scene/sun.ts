import type { DateKey } from '@/domain/dates';
import type { GeoPoint } from '@/domain/mountain';
import type { MinuteOfDay } from '@/domain/time';

const RAD = Math.PI / 180;

export interface SunPosition {
  /** Degrees above the horizon; negative before sunrise and after sunset. */
  altitude: number;
  /** Compass degrees, 0 = north, 90 = east. */
  azimuth: number;
}

/** US daylight saving: second Sunday of March to first Sunday of November. */
function isDaylightSaving(year: number, month: number, day: number): boolean {
  const firstSunday = (m: number) => 1 + ((7 - new Date(Date.UTC(year, m - 1, 1)).getUTCDay()) % 7);
  if (month < 3 || month > 11) return false;
  if (month === 3) return day >= firstSunday(3) + 7;
  if (month === 11) return day < firstSunday(11);
  return true;
}

/**
 * Where the sun is over a mountain at a wall-clock minute, to within about a
 * degree (NOAA's low-precision series). Minutes are the mountain's own local
 * time: Pacific in California, Mountain everywhere else in the dataset.
 */
export function sunPosition(point: GeoPoint, state: string, date: DateKey, minute: MinuteOfDay): SunPosition {
  const [year = 2026, month = 1, day = 1] = date.split('-').map(Number);
  const dayOfYear = Math.round((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 1)) / 86_400_000) + 1;
  const utcOffset = (state === 'CA' ? -8 : -7) + (isDaylightSaving(year, month, day) ? 1 : 0);

  const g = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (minute / 60 - 12) / 24);
  const equationOfTime =
    229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const declination =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g);

  const solarMinute = minute + equationOfTime + 4 * point.lon - 60 * utcOffset;
  const hourAngle = (solarMinute / 4 - 180) * RAD;
  const lat = point.lat * RAD;
  const sinAlt = Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle);
  const altitude = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const azimuth = Math.atan2(
    -Math.cos(declination) * Math.sin(hourAngle),
    Math.sin(declination) * Math.cos(lat) - Math.cos(declination) * Math.sin(lat) * Math.cos(hourAngle),
  );
  return { altitude: altitude / RAD, azimuth: (azimuth / RAD + 360) % 360 };
}
