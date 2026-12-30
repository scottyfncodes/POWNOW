import { type ReactNode, useMemo, useRef, useState } from 'react';
import { corridorFor } from '@/data/corridors';
import { mountainProfileFor } from '@/data/mountainProfiles';
import { resortSourceFor } from '@/data/resortSources';
import type { WeatherAlert } from '@/domain/alerts';
import type { MountainWeather, OperationsReport } from '@/domain/conditions';
import { PASS_LABELS, type Mountain, type Origin } from '@/domain/mountain';
import type { ParkingInfo } from '@/domain/parking';
import { formatPrice, type TicketPrice } from '@/domain/pricing';
import { type Availability, unavailable } from '@/domain/provenance';
import type { SnowpackObservation } from '@/domain/snowpack';
import { formatDuration } from '@/domain/time';
import { makeContext } from '@/engine/inputs';
import { resolveAccessRoutes } from '@/engine/routing';
import type { ProviderRegistry } from '@/providers/types';
import { sceneMoment, type SceneMoment } from '@/scene/conditions';
import { AlertBanner } from '@/ui/components/AlertBanner';
import { BasePeakConditions } from '@/ui/components/BasePeakConditions';
import { DataBadge } from '@/ui/components/DataBadge';
import { MountainProfilePanel } from '@/ui/components/MountainProfilePanel';
import { MountainStats } from '@/ui/components/MountainStats';
import { MountainScene } from '@/ui/components/MountainScene';
import { NavigateLinks } from '@/ui/components/NavigateLinks';
import { ParkingPanel } from '@/ui/components/ParkingPanel';
import { SnowpackPanel } from '@/ui/components/SnowpackPanel';
import { SnowTimeline } from '@/ui/components/SnowTimeline';
import { TrailMapPanel } from '@/ui/components/TrailMapPanel';
import type { ClockState } from '@/ui/hooks/useClock';
import { useAsync } from '@/ui/hooks/useRecommendation';
import { ShareSheet } from '@/ui/share/ShareSheet';
import type { ShareCardData } from '@/ui/share/shareCard';

export interface FactsViewProps {
  mountain: Mountain;
  registry: ProviderRegistry;
  clock: ClockState;
  /** `null` until the rider has said where they start. */
  origin: Origin | null;
  /** In place of the day plan: the question it is waiting on, or why there isn't one. */
  children: ReactNode;
}

interface MountainFacts {
  weather: Availability<MountainWeather>;
  snowpack: Availability<SnowpackObservation>;
  operations: Availability<OperationsReport>;
  alerts: Availability<WeatherAlert[]>;
  parking: Availability<ParkingInfo>;
  ticket: Availability<TicketPrice>;
}

/** A thrown provider error becomes an honest empty state, same as the engine's own input boundary. */
const attempt = async <T,>(providerId: string, run: () => Promise<Availability<T>>): Promise<Availability<T>> => {
  try {
    return await run();
  } catch (error) {
    return unavailable<T>(providerId, error instanceof Error ? error.message : 'Provider request failed.');
  }
};

/**
 * The mountain page when there is no day to plan there: nobody has said where
 * they start, or the ranking left it out. What it is, what's on the ground
 * today, how to get there, where to park and what to eat, with no score and
 * no verdict.
 *
 * Reads straight from the providers (one parallel batch for this mountain,
 * not the whole ranking) and, like everywhere else, shows a real value or
 * says it's unavailable.
 */
export function FactsView({ mountain, registry, clock, origin, children }: FactsViewProps) {
  const facts = useAsync<MountainFacts>(
    async () => {
      const context = makeContext(clock.today, clock.today, clock.now);
      const [weather, snowpack, operations, alerts, parking, ticket] = await Promise.all([
        attempt(registry.weather.id, () => registry.weather.getMountainWeather(mountain, context)),
        attempt(registry.snowpack.id, () => registry.snowpack.getSnowpack(mountain, context)),
        attempt(registry.mountain.id, () => registry.mountain.getOperations(mountain, context)),
        attempt(registry.alerts.id, () => registry.alerts.getAlerts(mountain, context)),
        attempt(registry.parking.id, () => registry.parking.getParkingInfo(mountain, context)),
        attempt(registry.pricing.id, () => registry.pricing.getTicketPrice(mountain, context)),
      ]);
      return { weather, snowpack, operations, alerts, parking, ticket };
    },
    // `clock.now` is read inside but deliberately not a dependency: the
    // profile must not re-fetch every minute the tab is open.
    [mountain.id, clock.today, registry],
  );

  const ready = facts.status === 'ready' ? facts.data : null;

  const [sharing, setSharing] = useState(false);
  const snowForCard = ready?.weather.status === 'ok' ? ready.weather.data.snowHistory : null;
  const shareData = useMemo(
    (): ShareCardData => ({ mountain, snow: snowForCard, today: clock.today, usingDemoData: registry.usingDemoData, host: window.location.host }),
    [mountain, snowForCard, clock.today, registry.usingDemoData],
  );

  const moment = useMemo((): SceneMoment => {
    const weather = ready?.weather.status === 'ok' ? ready.weather.data : null;
    const snowpack = ready?.snowpack.status === 'ok' ? ready.snowpack.data : null;
    return sceneMoment(mountain, clock.today, clock.now, {
      hourly: weather?.hourly ?? null,
      depthIn: snowpack?.snowDepthIn ?? weather?.modelSnowDepthIn ?? null,
      freshIn: weather?.overnightSnowIn ?? null,
      summitWindMph: weather?.peak?.windMph ?? null,
    });
  }, [mountain, ready, clock.today, clock.now]);

  const reference = mountainProfileFor(mountain.id);

  return (
    <>
      <div className="stack profilescreen-body">
        <ProfileHero
          mountain={mountain}
          moment={moment}
          officialSite={reference?.officialWebsite ?? null}
          // The card is about the snow coming: wait for the forecast before offering it.
          onShare={facts.status === 'loading' || facts.status === 'idle' ? null : () => setSharing(true)}
        />

        {children}

        {/* Today's conditions and the logistics of getting there, then what never changes. */}
        <section className="panel profilescreen-now" aria-labelledby="profile-now-heading" aria-busy={!ready}>
          <header className="panel-head">
            <h2 id="profile-now-heading" className="section-title">
              On the ground today
            </h2>
            {ready?.weather.status === 'ok' && <DataBadge provenance={ready.weather.provenance} />}
          </header>
          {ready ? <GroundToday facts={ready} /> : <NowSkeleton failed={facts.status === 'error'} onRetry={facts.reload} />}
        </section>

        <GettingThere mountain={mountain} origin={origin} />

        {ready && <ParkingPanel parking={ready.parking} />}

        <TicketFacts mountain={mountain} ticket={ready?.ticket ?? null} />

        <TrailMapPanel mountain={mountain} trailMap={reference?.trailMap ?? null} />

        <MountainStats mountain={mountain} />

        <MountainProfilePanel mountain={mountain} profile={reference} />
      </div>
      {sharing && <ShareSheet data={shareData} onClose={() => setSharing(false)} />}
    </>
  );
}

function ProfileHero({
  mountain,
  moment,
  officialSite,
  onShare,
}: {
  mountain: Mountain;
  moment: SceneMoment;
  officialSite: string | null;
  /** Null while the forecast the card is built on is still loading. */
  onShare: (() => void) | null;
}) {
  const windowRef = useRef<HTMLDivElement | null>(null);
  return (
    <section className="profilehero" aria-labelledby="profilehero-name">
      <MountainScene mountain={mountain} moment={moment} windowRef={windowRef} ground="#0c1118" className="profilehero-scene" />
      <p className="eyebrow profilehero-region">
        {mountain.region} · {mountain.state}
      </p>
      <h1 id="profilehero-name" className="profilehero-name">
        {mountain.name}
      </h1>
      <div ref={windowRef} className="profilehero-window" />
      <div className="profilehero-actions">
        {officialSite && (
          <a className="button button-quiet profilehero-site" href={officialSite} target="_blank" rel="noreferrer">
            Official site ↗
          </a>
        )}
        <button type="button" className="button button-quiet profilehero-share" onClick={onShare ?? undefined} disabled={!onShare}>
          Share
        </button>
      </div>
    </section>
  );
}

function GroundToday({ facts }: { facts: MountainFacts }) {
  const weather = facts.weather.status === 'ok' ? facts.weather.data : null;
  const ops = facts.operations.status === 'ok' ? facts.operations.data : null;
  const snowpack = facts.snowpack.status === 'ok' ? facts.snowpack.data : null;
  const alerts = facts.alerts.status === 'ok' ? facts.alerts.data : [];
  const demo = facts.weather.status === 'ok' && facts.weather.provenance.source === 'demo';

  return (
    <div className="stack profilenow">
      <AlertBanner alerts={alerts} />

      {weather ? (
        <>
          <dl className="profilenow-snow">
            <div className={weather.overnightSnowIn >= 3 ? 'is-fresh' : undefined}>
              <dt>Overnight</dt>
              <dd className="numeral">{weather.overnightSnowIn.toFixed(1)}″</dd>
            </div>
            <div>
              <dt>Last 72 hours</dt>
              <dd className="numeral">{weather.recentSnow72hIn.toFixed(1)}″</dd>
            </div>
            <div>
              <dt>Since a refresh</dt>
              <dd className="numeral">
                {weather.daysSinceStorm === 0 ? 'Today' : `${weather.daysSinceStorm} day${weather.daysSinceStorm === 1 ? '' : 's'}`}
              </dd>
            </div>
          </dl>
          {weather.summary && <p className="profilenow-summary">{weather.summary}</p>}
          <BasePeakConditions base={weather.base} peak={weather.peak} />
        </>
      ) : (
        <p className="profilenow-unavailable">Weather unavailable for this mountain right now.</p>
      )}

      <SnowpackPanel snowpack={snowpack} modelSnowDepthIn={weather?.modelSnowDepthIn ?? null} demo={demo} />

      <SnowTimeline history={weather?.snowHistory ?? null} />

      {ops ? (
        <dl className="conditionspanel-ops">
          <div>
            <dt>Lifts</dt>
            <dd className="numeral">
              {ops.liftsOpen != null ? ops.liftsOpen : ops.liftsExpectedOpen} / {ops.liftsTotal}
            </dd>
          </div>
          <div>
            <dt>Runs open</dt>
            <dd className="numeral">
              {ops.trailsOpen != null && ops.trailsTotal ? `${ops.trailsOpen} / ${ops.trailsTotal}` : 'Not reported'}
            </dd>
          </div>
          <div>
            <dt>Groomed</dt>
            <dd className="numeral">{Math.round(ops.groomedShare * 100)}%</dd>
          </div>
        </dl>
      ) : (
        <p className="profilenow-unavailable">Lift and terrain status unavailable.</p>
      )}
    </div>
  );
}

function NowSkeleton({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  if (failed) {
    return (
      <p className="profilenow-unavailable">
        Couldn't load today's conditions.{' '}
        <button type="button" className="linkbutton" onClick={onRetry}>
          Try again
        </button>
      </p>
    );
  }
  return (
    <div className="profilenow-skeleton" aria-label="Loading today's conditions">
      <span />
      <span />
      <span />
    </div>
  );
}

function GettingThere({ mountain, origin }: { mountain: Mountain; origin: Origin | null }) {
  const [route] = origin ? resolveAccessRoutes(mountain, origin) : [];
  const from = origin?.id === 'gps' ? 'your location' : origin?.shortName;
  return (
    <section className="panel profileroute" aria-labelledby="profileroute-heading">
      <header className="panel-head">
        <h2 id="profileroute-heading" className="section-title">
          Getting there
        </h2>
        {origin && <span className="panel-head-note">from {from}</span>}
      </header>
      {!origin ? null : route ? (
        <>
          <p className="profileroute-label">{route.label}</p>
          <dl className="mapscreen-route-stats">
            <div>
              <dt>Distance</dt>
              <dd className="numeral">{Math.round(route.distanceMiles)} mi</dd>
            </div>
            <div>
              <dt>No traffic</dt>
              <dd className="numeral">{formatDuration(route.freeFlowMinutes)}</dd>
            </div>
            <div>
              <dt>Road</dt>
              <dd>{corridorFor(route.corridorId).shorthand}</dd>
            </div>
          </dl>
          <p className="profileroute-note">
            Drive time with no traffic and dry roads.
          </p>
        </>
      ) : (
        <p className="profilenow-unavailable">No route known from {from}.</p>
      )}
      <NavigateLinks destination={mountain.coordinates} destinationLabel={mountain.name} origin={origin?.coordinates} />
    </section>
  );
}

function TicketFacts({ mountain, ticket }: { mountain: Mountain; ticket: Availability<TicketPrice> | null }) {
  const purchaseUrl = resortSourceFor(mountain.id).officialPurchaseUrl;
  const price = ticket?.status === 'ok' ? ticket.data : null;
  const passes = mountain.passAffiliations.filter((pass) => pass !== 'independent');
  return (
    <section className="panel ticketpanel" aria-labelledby="profileticket-heading">
      <h2 id="profileticket-heading" className="section-title">
        Lift tickets
      </h2>
      <p className="profileticket-passes">
        {passes.length > 0
          ? `Included on the ${passes.map((pass) => PASS_LABELS[pass]).join(' and ')}.`
          : 'Not on a multi-resort pass (independent).'}
      </p>
      {price ? (
        <p className="ticketpanel-price">
          <span className="ticketpanel-amount numeral">{formatPrice(price.adultDay, price.currency)}</span>
          <span className="ticketpanel-note">
            adult day today · window {formatPrice(price.windowRate, price.currency)}
          </span>
        </p>
      ) : null}
      {purchaseUrl && (
        <a className="profileticket-buy" href={purchaseUrl} target="_blank" rel="noreferrer">
          Buy at the resort ↗
        </a>
      )}
    </section>
  );
}
