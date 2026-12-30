import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { resolveEnvironment } from '@/config/env';
import { findMountain, MOUNTAINS } from '@/data/mountains';
import { GPS_ORIGIN_ID } from '@/data/origins';
import type { Mountain, Origin } from '@/domain/mountain';
import { EVIDENCE_LABEL, type OutlookSignal } from '@/domain/outlook';
import { formatClock, formatDuration, type MinuteOfDay } from '@/domain/time';
import { clockSpan, type HeadHome, headHome, type HomeTime } from '@/engine/headHome';
import { type DayInputs, loadDayInputs, makeContext } from '@/engine/inputs';
import { haversineMiles, nearest } from '@/lib/geo';
import type { ProviderRegistry } from '@/providers/types';
import { relativeTime } from '@/ui/components/DataSources';
import { HighwayLines } from '@/ui/components/HighwayLines';
import { LiveTrafficHome } from '@/ui/components/LiveTrafficHome';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import { StartAsk } from '@/ui/components/StartAsk';
import { signalSource } from '@/ui/components/TravelOutlook';
import type { ClockState } from '@/ui/hooks/useClock';
import { useLiveTraffic } from '@/ui/hooks/useLiveTraffic';
import { useAsync } from '@/ui/hooks/useRecommendation';
import { LoadingScreen } from './LoadingScreen';

/** Within this of a mountain counts as being there. Neighbours can both be; the closer one is taken, and can be changed. */
const AT_MOUNTAIN_MILES = 8;
/** Reports and measured times move on: an answer older than this is quietly asked for again. */
const STALE_MS = 5 * 60 * 1000;

export interface LeaveScreenProps {
  /** `null` until the rider says which mountain they are at. */
  mountainId: string | null;
  registry: ProviderRegistry;
  clock: ClockState;
  origin: Origin | null;
  onOriginChange: (origin: Origin) => void;
  onPickMountain: (mountainId: string) => void;
  onBack: () => void;
}

/**
 * "I'm at the mountain." One question, when to leave, for whoever is up there
 * already, whether or not this app sent them. It needs a mountain and a home
 * and nothing else.
 */
export function LeaveScreen({ mountainId, registry, clock, origin, onOriginChange, onPickMountain, onBack }: LeaveScreenProps) {
  const mountain = mountainId ? (findMountain(mountainId) ?? null) : null;
  const [picking, setPicking] = useState<'mountain' | 'home' | null>(null);
  // "Current location" taken up here is the mountain, not home.
  const homeKnown = origin !== null && !(origin.id === GPS_ORIGIN_ID && mountain && haversineMiles(origin.coordinates, mountain.coordinates) < AT_MOUNTAIN_MILES);

  const page = (body: ReactNode) => (
    <div className="screen">
      <ScreenHeader onBack={onBack} title="HEADING HOME" />
      <div role="main" className="screen-body shell leavescreen">
        {body}
      </div>
    </div>
  );

  if (!mountain || picking === 'mountain') {
    return page(
      <MountainAsk
        origin={origin}
        onPick={(id) => {
          setPicking(null);
          onPickMountain(id);
        }}
      />,
    );
  }
  if (!homeKnown || picking === 'home') {
    return page(
      <StartAsk
        byAddress
        title="Where is home?"
        why={`The drive back from ${mountain.name} is timed to there.`}
        onChange={(next) => {
          setPicking(null);
          onOriginChange(next);
        }}
      />,
    );
  }
  return page(
    <Answer key={`${mountain.id}:${origin!.id}:${origin!.coordinates.lat}`} mountain={mountain} home={origin!} registry={registry} clock={clock} onChange={setPicking} />,
  );
}

function MountainAsk({ origin, onPick }: { origin: Origin | null; onPick: (mountainId: string) => void }) {
  const [query, setQuery] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  // Closest to home first: the likeliest answers are the ones people drive to.
  const listed = useMemo(() => {
    const miles = (mountain: Mountain) => (origin ? haversineMiles(origin.coordinates, mountain.coordinates) : 0);
    return [...MOUNTAINS].sort((a, b) => miles(a) - miles(b) || a.name.localeCompare(b.name));
  }, [origin]);
  const needle = query.trim().toLowerCase();
  const shown = listed.filter((mountain) => !needle || `${mountain.name} ${mountain.shortName} ${mountain.region}`.toLowerCase().includes(needle));

  // Asked for on tap, used once to find the mountain, and let go.
  const locate = () => {
    if (!navigator.geolocation) {
      setProblem("This browser can't share your location. Pick your mountain below.");
      return;
    }
    setProblem(null);
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false);
        const here = { lat: coords.latitude, lon: coords.longitude };
        const closest = nearest(here, MOUNTAINS);
        if (haversineMiles(here, closest.coordinates) <= AT_MOUNTAIN_MILES) onPick(closest.id);
        else setProblem("You don't look to be at a mountain we cover. Pick one below.");
      },
      () => {
        setLocating(false);
        setProblem("Couldn't find your location. Pick your mountain below.");
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
    );
  };

  return (
    <section className="leaveask" aria-labelledby="leaveask-title">
      <h1 id="leaveask-title" className="startask-title">
        Which mountain are you at?
      </h1>
      <button type="button" className="originpicker-locate" onClick={locate} disabled={locating} aria-busy={locating}>
        {locating ? 'Finding your mountain…' : 'Find it from my location'}
      </button>
      <p className="originpicker-privacy">Used once to find the mountain. Never saved or sent.</p>
      {problem && (
        <p className="originpicker-problem" role="alert">
          {problem}
        </p>
      )}
      <input type="search" className="homefilters-search" aria-label="Search mountains" placeholder="Or type its name" value={query} onChange={(event) => setQuery(event.target.value)} />
      <ul className="leaveask-list" aria-label="Mountains">
        {shown.map((mountain) => (
          <li key={mountain.id}>
            <button type="button" className="leaveask-mountain" onClick={() => onPick(mountain.id)}>
              <span className="leaveask-name">{mountain.name}</span>
              <span className="leaveask-where">
                {mountain.region}, {mountain.state}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="homelist-empty">No mountain matches that.</p>}
    </section>
  );
}

function Answer({ mountain, home, registry, clock, onChange }: { mountain: Mountain; home: Origin; registry: ProviderRegistry; clock: ClockState; onChange: (what: 'mountain' | 'home') => void }) {
  const loaded = useAsync(async () => ({ inputs: await loadDayInputs(registry, mountain, home, makeContext(clock.today, clock.today, clock.now)), at: Date.now() }), [registry, mountain, home, clock.today]);
  const { refresh } = loaded;
  const loadedAt = loaded.status === 'ready' ? loaded.data.at : null;
  useEffect(() => {
    const catchUp = () => {
      if (loadedAt !== null && document.visibilityState === 'visible' && Date.now() - loadedAt > STALE_MS) refresh();
    };
    catchUp();
    document.addEventListener('visibilitychange', catchUp);
    return () => document.removeEventListener('visibilitychange', catchUp);
  }, [clock.now, loadedAt, refresh]);

  if (loaded.status === 'idle' || loaded.status === 'loading') return <LoadingScreen label={`Checking the drive home from ${mountain.name}`} />;

  const trip = (
    <p className="leavetrip">
      <button type="button" className="linkbutton" onClick={() => onChange('mountain')} aria-label={`At ${mountain.name}. Change mountain`}>
        {mountain.name}
      </button>{' '}
      to{' '}
      <button type="button" className="linkbutton" onClick={() => onChange('home')} aria-label={`Home is ${home.shortName}. Change home`}>
        {home.id === GPS_ORIGIN_ID ? 'where you started' : home.shortName}
      </button>
    </p>
  );
  if (loaded.status === 'error') {
    return (
      <>
        {trip}
        <h1 className="leave-headline">We can't read the drive home right now.</h1>
        <button type="button" className="button picks-retry" onClick={loaded.reload}>
          Try again
        </button>
      </>
    );
  }
  const { inputs } = loaded.data;
  return (
    <>
      {trip}
      <Call answer={headHome(inputs, clock.now)} inputs={inputs} mountain={mountain} />
      <p className="leave-foot">
        Checked {relativeTime(new Date(loadedAt!).toISOString())}. Look before you set off, and leave the phone alone once you're driving.
      </p>
    </>
  );
}

function Call({ answer, inputs, mountain }: { answer: HeadHome; inputs: DayInputs; mountain: Mountain }) {
  const pages = roadPages(inputs);
  const environment = resolveEnvironment();
  const liveTraffic = useLiveTraffic();
  if (answer.status === 'closed' || answer.status === 'warned') {
    const [agency] = pages;
    const where = answer.status === 'closed' ? closureOf(inputs, answer.road) : null;
    return (
      <>
        <h1 className="leave-headline is-stop">{answer.status === 'closed' ? `${answer.road} is closed on the way home.` : "Don't set off yet."}</h1>
        <p className="leave-detail">
          {where ? `${answer.because.source}: ${where}` : answer.because.text}
          <Evidence signal={answer.because} />
        </p>
        <p className="leave-detail">
          {answer.status === 'closed'
            ? "We won't suggest a time to leave until it reopens. Stay put rather than wait in the car."
            : "We won't suggest a time to leave while that warning is in force."}
        </p>
        {agency && (
          <a className="button leave-agency" href={agency.url} target="_blank" rel="noreferrer">
            {answer.status === 'closed' ? `Check ${agency.name}` : agency.name}
            <span aria-hidden="true"> ↗</span>
          </a>
        )}
      </>
    );
  }

  const reading = inputs.readings?.return ?? null;
  // The measurement below carries its own link to the agency.
  const links = reading ? pages.slice(1) : pages;
  const roadReport = inputs.primaryRoadStatus?.status === 'ok';
  const concerns = (
    <section className="leave-concerns" aria-labelledby="leave-concerns-title">
      <h2 id="leave-concerns-title" className="section-title">
        Worth knowing
      </h2>
      <ul>
        {answer.concerns.filter((signal) => answer.status !== 'answer' || signal.text !== answer.detail).map((signal) => (
          <li key={signal.text}>
            {signal.text}
            <Evidence signal={signal} />
          </li>
        ))}
        {answer.concerns.length === 0 && (
          <li>
            {roadReport ? 'No closure, chain law, heavy snow or strong wind in the reports and forecasts we could read.' : 'No heavy snow or strong wind in the forecasts we could read.'}
          </li>
        )}
        {!roadReport && <li>No road report right now, so we can't tell you about closures or chain laws.</li>}
      </ul>
      {reading && <HighwayLines read={{ reading, slowSpots: [] }} />}
      {links.length > 0 && (
        <p className="leave-pages">
          {links.map((page) => (
            <a key={page.url} href={page.url} target="_blank" rel="noreferrer">
              {page.name}
              <span aria-hidden="true"> ↗</span>
            </a>
          ))}
        </p>
      )}
    </section>
  );

  if (answer.status === 'unknown') {
    return (
      <>
        <h1 className="leave-headline">We can't time the drive home right now.</h1>
        <p className="leave-detail">{inputs.inbound.status !== 'ok' ? inputs.inbound.reason : 'No drive time for this trip.'}</p>
        {concerns}
      </>
    );
  }

  const { now, best, other, avoid } = answer;
  const inbound = inputs.inbound.status === 'ok' ? inputs.inbound.data.routeId : null;
  const route = inputs.routes.find((candidate) => candidate.id === inbound);
  // An agency times part of the drive. The rest is still our estimate, and the tag says both.
  const tag = (time: HomeTime) => (time.basis === 'live' ? `Live ${reading?.highway ?? 'highway'}, rest estimated` : EVIDENCE_LABEL.typical);
  return (
    <>
      <h1 className="leave-headline">{answer.headline}</h1>
      <p className="leave-detail">
        {answer.detail}
        <span className="srctag">{EVIDENCE_LABEL[answer.evidence]}</span>
      </p>
      <dl className="leavetimes">
        <Time label={avoid?.from === now.departure && !best ? 'Leave now, best window' : 'Leave now'} when={formatClock(now.departure)} time={now} tag={tag(now)} lead={!best && avoid?.from === now.departure} />
        {best && <Time label="Best window" when={best.when} time={best.time} tag={tag(best.time)} lead />}
        {other && <Time label="Or" when={other.when} time={other.time} tag={tag(other.time)} />}
        {avoid && <Time label="Avoid" when={spanOf(avoid.from, avoid.until)} time={avoid.worst} tag={tag(avoid.worst)} drive={`if you leave at ${formatClock(avoid.worst.departure)}`} />}
      </dl>
      <p className="leave-range">Arrivals are ranges we allow for, wider when nothing is timing the road. They can still be wrong.</p>
      {liveTraffic && (
        <LiveTrafficHome apiBaseUrl={environment.trafficApiBaseUrl} mountain={route?.destinationPoint ?? mountain.coordinates} home={route?.originPoint ?? inputs.origin.coordinates} later={answer.later} />
      )}
      {concerns}
    </>
  );
}

function Time({ label, when, time, tag, drive, lead = false }: { label: string; when: string; time: HomeTime; tag: string; drive?: string; lead?: boolean }) {
  return (
    <div className={`leavetimes-row${lead ? ' is-lead' : ''}`}>
      <dt>
        <span className="leavetimes-label">{label}</span>
        <span className="leavetimes-when numeral">{when}</span>
      </dt>
      <dd>
        <span className="leavetimes-home numeral">
          Home {clockSpan(time.home[0], time.home[1])}
        </span>
        <span className="leavetimes-drive">
          {drive ?? `about ${formatDuration(time.driveMinutes)} in the car`}
          <span className="srctag">{tag}</span>
        </span>
      </dd>
    </div>
  );
}

const spanOf = (from: MinuteOfDay | null, until: MinuteOfDay | null): string =>
  from !== null && until !== null ? clockSpan(from, until) : until !== null ? `Until ${formatClock(until)}` : from !== null ? `After ${formatClock(from)}` : 'The rest of tonight';

function Evidence({ signal }: { signal: OutlookSignal }) {
  return (
    <span className="outlookleg-source">
      <span className="srctag is-lead">{EVIDENCE_LABEL[signal.kind]}</span>
      {signalSource(signal)}
    </span>
  );
}

/** Where it is shut, in the agency's own words, from the closure that is on the way home. */
function closureOf(inputs: DayInputs, road: string): string | null {
  const leg = inputs.drive?.legs.return.leg;
  const heading = leg?.profile.directionLabel[leg.direction].toLowerCase();
  if (inputs.primaryRoadStatus?.status !== 'ok') return null;
  const closure = inputs.primaryRoadStatus.data.closures.find((entry) => (!entry.road || entry.road === road) && (!entry.direction || !heading || heading.startsWith(entry.direction)));
  return closure?.description || null;
}

/** Where the agency itself says what the road is doing: the corridor's own pages, or the page the report came from. */
function roadPages(inputs: DayInputs): { name: string; url: string }[] {
  const profile = inputs.drive?.legs.return.leg?.profile;
  if (profile) return [profile.agencyPage, ...profile.morePages];
  const status = inputs.primaryRoadStatus;
  if (status?.status !== 'ok' || !status.data.sourceUrl) return [];
  return [{ name: `${status.data.agency ?? 'The road agency'}'s road reports`, url: status.data.sourceUrl }];
}
