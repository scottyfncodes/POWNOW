import type { ReactNode } from 'react';
import { PASS_LABELS, type Mountain } from '@/domain/mountain';
import { formatClock } from '@/domain/time';
import { ElevationSilhouette } from './ElevationSilhouette';

/** What never changes: the character of the place, the passes it's on, its size, its lifts and its hours. */
export function MountainStats({ mountain }: { mountain: Mountain }) {
  const { terrain, lifts, operations, elevations } = mountain;
  const sameOpen = operations.weekdayOpen === operations.weekendOpen;
  return (
    <section className="panel profilestats" aria-labelledby="profilestats-heading">
      <h2 id="profilestats-heading" className="section-title">
        The mountain
      </h2>
      <p className="profilestats-character">{mountain.character}</p>
      <PassTags mountain={mountain} />
      <ElevationSilhouette mountain={mountain} />
      <dl className="profilestats-grid">
        <Stat label="Vertical" value={`${elevations.verticalFt.toLocaleString()}′`} />
        <Stat label="Acres" value={terrain.acres.toLocaleString()} />
        <Stat label="Trails" value={terrain.trails} />
        <Stat label="Lifts" value={lifts.total} note={`${lifts.highSpeed} high-speed`} />
        <Stat label="Above treeline" value={`${Math.round(terrain.aboveTreelineShare * 100)}%`} />
        <Stat label="Wind-prone lifts" value={lifts.windExposed} />
      </dl>
      <dl className="profilestats-hours">
        <div>
          <dt>{sameOpen ? 'First chair' : 'First chair · weekdays'}</dt>
          <dd className="numeral">{formatClock(operations.weekdayOpen)}</dd>
        </div>
        {!sameOpen && (
          <div>
            <dt>First chair · weekends</dt>
            <dd className="numeral">{formatClock(operations.weekendOpen)}</dd>
          </div>
        )}
        <div>
          <dt>Last chair</dt>
          <dd className="numeral">{formatClock(operations.lastChair)}</dd>
        </div>
      </dl>
    </section>
  );
}

function PassTags({ mountain }: { mountain: Mountain }) {
  return (
    <ul className="passtags" aria-label="Passes">
      {mountain.passAffiliations.map((pass) => (
        <li key={pass} className={`chip passchip passchip-${pass}`}>
          {PASS_LABELS[pass]}
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="profilestat">
      <dt>{label}</dt>
      <dd>
        <span className="profilestat-value numeral">{value}</span>
        {note && <span className="profilestat-note">{note}</span>}
      </dd>
    </div>
  );
}
