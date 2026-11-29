import type { TimelineEvent } from '@/domain/plan';
import { formatClock } from '@/domain/time';
import { GoogleMapsAttribution } from './GoogleMapsAttribution';
import { ESTIMATE_NOTE } from './DriveSource';

/** The recommendation as a plan for the day, not a set of readings. */
export function Timeline({
  events,
  googleRouted = false,
  estimated = false,
}: {
  events: TimelineEvent[];
  googleRouted?: boolean;
  /** The drive times in it are the route estimate: say so under the list. */
  estimated?: boolean;
}) {
  if (events.length === 0) return null;
  return (
    <section className="panel" aria-labelledby="timeline-heading">
      <header className="panel-head">
        <h2 id="timeline-heading" className="section-title">
          Your day
        </h2>
      </header>
      <ol className="timeline">
        {events.map((event, index) => (
          <li
            key={`${event.minute}-${index}`}
            className={`timeline-item${event.emphasis ? ' is-key' : ''}`}
          >
            <span className="timeline-time numeral">{formatClock(event.minute)}</span>
            <span className="timeline-marker" aria-hidden="true" />
            <span className="timeline-body">
              <span className="timeline-label">{event.label}</span>
              {event.detail && <span className="timeline-detail">{event.detail}</span>}
            </span>
          </li>
        ))}
      </ol>
      {estimated && <p className="timeline-note">Drive times: {ESTIMATE_NOTE.charAt(0).toLowerCase() + ESTIMATE_NOTE.slice(1)}</p>}
      {googleRouted && <GoogleMapsAttribution />}
    </section>
  );
}
