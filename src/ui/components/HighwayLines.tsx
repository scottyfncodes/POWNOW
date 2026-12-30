import type { CorridorReading } from '@/domain/corridor';
import type { HighwayRead } from '@/domain/plan';
import { formatClock, formatDuration } from '@/domain/time';
import { READING_MAX_AGE_MINUTES } from '@/engine/corridor';
import { relativeTime } from './DataSources';

const emptyRoad = ({ segment, freeFlowMinutes }: CorridorReading): string =>
  segment.minutes - freeFlowMinutes >= 5 ? `About ${formatDuration(freeFlowMinutes)} with an empty road.` : 'About what an empty road takes.';

/**
 * What is known about the highway part of one leg, in two lines that never
 * mix: what the agency is measuring there now, named as the stretch it
 * covers, and where the drive usually slows, tagged as the estimate it is.
 */
export function HighwayLines({ read }: { read: HighwayRead | null | undefined }) {
  if (!read) return null;
  const { reading, slowSpots } = read;
  // The page can sit open for an hour: a measurement that has aged out stops being shown as now.
  const fresh = reading && Date.now() - Date.parse(reading.segment.updatedAt) <= READING_MAX_AGE_MINUTES * 60_000;
  return (
    <>
      {fresh && (
        <p className="gettherepanel-road">
          <span className="gettherepanel-road-key">{reading.highway} now</span>
          <span>
            <strong>{reading.agency}:</strong> {reading.segment.name}, <strong className="numeral">{formatDuration(reading.segment.minutes)}</strong>.{' '}
            <span className="gettherepanel-road-scope">
              {reading.directionLabel}, {reading.segmentMiles} highway miles, not the whole drive. {emptyRoad(reading)}
            </span>
          </span>
          <span className="gettherepanel-road-meta">
            Timed {relativeTime(reading.segment.updatedAt)} ·{' '}
            <a href={reading.agencyPage.url} target="_blank" rel="noreferrer">
              {reading.agencyPage.name}<span aria-hidden="true"> ↗</span>
            </a>
          </span>
        </p>
      )}
      {slowSpots.length > 0 && (
        <p className="gettherepanel-road">
          <span className="gettherepanel-road-key">Usually slow</span>
          <span>
            {slowSpots.map((spot, index) => (
              <span key={spot.name}>
                {index > 0 && ', '}
                {spot.name} <span className="numeral">+{formatDuration(spot.minutes)}</span>
              </span>
            ))}
            {slowSpots.length > 1 ? `, from about ${formatClock(slowSpots[0]!.at)}.` : ` around ${formatClock(slowSpots[0]!.at)}.`}
          </span>
          <span className="gettherepanel-road-meta">
            <span className="srctag is-lead">Estimate</span>
            {slowSpots.some((spot) => spot.timing === 'published')
              ? 'The hours follow CDOT traffic reports. The minutes are our estimate.'
              : 'Our estimate for this kind of day.'}
          </span>
        </p>
      )}
    </>
  );
}
