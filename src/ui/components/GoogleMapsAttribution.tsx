import type { SkiDayPlan } from '@/domain/plan';
import logoUrl from '@/assets/google-maps-logo-white.svg';

/** The traffic provider id of live Google Routes curves (providers/live/googleRoutesTraffic.ts). */
const GOOGLE_ROUTES = 'google-routes';

/**
 * Whether a plan's drive times came from Google. Google's Routes API policies
 * require Google Maps attribution wherever Routes content is shown off a
 * Google Map, and pownow's drive times, departures and arrivals are built from
 * it whenever live traffic answered.
 */
export function usesGoogleRouting(plan: SkiDayPlan): boolean {
  if (!plan.departure) return false;
  return plan.dataSources.some(
    (source) => source.label === 'Traffic' && source.provider === GOOGLE_ROUTES && source.status !== 'unavailable',
  );
}

/**
 * The Google Maps logo, as Google's attribution guidelines specify: the
 * official white logo unmodified on a plain dark background, 18px tall (16 to
 * 19 allowed), with its clear space, labelled "Google Maps" for assistive
 * technology, at the top or bottom of the container whose content it credits.
 */
export function GoogleMapsAttribution({ className }: { className?: string }) {
  return (
    <span className={`gmaps-attribution${className ? ` ${className}` : ''}`} translate="no">
      <img src={logoUrl} alt="Google Maps" width={98} height={18} />
    </span>
  );
}
