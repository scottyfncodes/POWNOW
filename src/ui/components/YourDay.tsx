import type { ReactNode } from 'react';
import type { SkiDayPlan, TimelineEvent } from '@/domain/plan';
import { formatClock, formatDuration } from '@/domain/time';
import { ESTIMATE_NOTE, EstimateTag, isEstimatedDrive } from './DriveSource';
import { GoogleMapsAttribution, usesGoogleRouting } from './GoogleMapsAttribution';

/** The day by the clock, from the driveway and back: the one place its times are listed. */
export function YourDay({ plan }: { plan: SkiDayPlan }) {
  if (plan.timeline.length === 0) return null;
  return (
    <section className="reccard-day" aria-labelledby="day-heading">
      <h2 id="day-heading" className="eyebrow">
        Your day
      </h2>
      <ol className="timeline">
        {plan.timeline.map((event) => {
          const detail = detailFor(event, plan);
          return (
            <li key={event.kind} className={`timeline-item${event.emphasis ? ' is-key' : ''}`}>
              <span className="timeline-time numeral">{formatClock(event.minute)}</span>
              <span className="timeline-marker" aria-hidden="true" />
              <span className="timeline-body">
                <span className="timeline-label">{event.label}</span>
                {detail && <span className="timeline-detail">{detail}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      {plan.snowState === 'unavailable' && <p className="timeline-note">No weather feed to time the snow.</p>}
      {isEstimatedDrive(plan) && <p className="timeline-note">Drive times: {ESTIMATE_NOTE.charAt(0).toLowerCase() + ESTIMATE_NOTE.slice(1)}</p>}
      {usesGoogleRouting(plan) && <GoogleMapsAttribution />}
    </section>
  );
}

/** What the plan knows about a moment beyond its time. */
function detailFor(event: TimelineEvent, { departure, return: ret, ...plan }: SkiDayPlan): ReactNode {
  const tag = plan.travelBasis === 'estimate' && <EstimateTag />;
  switch (event.kind) {
    case 'leave':
      return departure && <>{formatDuration(departure.driveMinutes)} drive{tag}</>;
    case 'window':
      return departure && departure.primeCaptured > 0
        ? `${event.detail}, ${formatDuration(departure.primeCaptured)} of it yours`
        : `${event.detail}. You miss it leaving at this time`;
    case 'head-home':
      return ret && `${formatDuration(ret.mountainMinutes)} on the hill`;
    case 'home':
      return ret && <>{formatDuration(ret.driveMinutes)} back{tag}</>;
    default:
      return event.detail;
  }
}
