import type { CorridorSegment } from '@/domain/corridor';
import type { TravelCurve } from '@/domain/conditions';
import type { AccessRoute, Mountain, Origin } from '@/domain/mountain';
import { type Availability, unavailable } from '@/domain/provenance';
import type { RoadStatus } from '@/domain/road';
import type { SnowpackObservation } from '@/domain/snowpack';
import type {
  CorridorTimesProvider,
  Place,
  PlaceKind,
  PlacesProvider,
  ProviderRegistry,
  ProviderContext,
  RoadConditionProvider,
  SnowpackProvider,
  TrafficProvider,
} from '@/providers/types';
import { TRAFFIC_NOTES } from './googleRoutesTraffic';

/**
 * The honest alternative to a demo fallback.
 *
 * `createLiveRegistry` used to fill an unconfigured slot (no traffic server,
 * road conditions not enabled) with the matching `Demo*Provider` — plausible
 * numbers, correctly labeled `source: 'demo'`, but still a value where the
 * honest answer is "we don't have one." That is no longer how a live
 * registry degrades: every slot it can't genuinely serve reports
 * `unavailable`, the same as a live request that actually failed. This file
 * has no import from `providers/demo` — nothing under `providers/live/`
 * does — so there is no path from a live-mode registry to a demo value,
 * not even a config-time one.
 *
 * `usingDemoData` on the registry stays about *pricing/places-style*
 * static-demo slots, not about this — a slot reporting `unavailable` was
 * never "using demo data" in the first place.
 */
export class UnavailableTrafficProvider implements TrafficProvider {
  readonly id = 'traffic-unconfigured';

  async getTravelCurve(
    _route: AccessRoute,
    _direction: 'outbound' | 'return',
    _context: ProviderContext,
  ): Promise<Availability<TravelCurve>> {
    return unavailable(this.id, 'No data proxy configured (VITE_API_BASE_URL is unset), so traffic cannot be routed.');
  }
}

export class UnavailableRoadConditionProvider implements RoadConditionProvider {
  readonly id = 'roads-disabled';

  async getCorridorStatus(_corridorId: string, _context: ProviderContext): Promise<Availability<RoadStatus>> {
    return unavailable(this.id, 'Road-condition reporting is off (VITE_ENABLE_ROAD_CONDITIONS=false or no proxy configured).');
  }
}

export class UnavailableCorridorTimesProvider implements CorridorTimesProvider {
  readonly id = 'travel-times-unconfigured';

  async getSegments(_context: ProviderContext): Promise<Availability<CorridorSegment[]>> {
    return unavailable(this.id, 'No data proxy configured (VITE_API_BASE_URL is unset), so CDOT travel times cannot be reached.');
  }
}

export class UnavailableSnowpackProvider implements SnowpackProvider {
  readonly id = 'snowpack-unconfigured';

  async getSnowpack(_mountain: Mountain, _context: ProviderContext): Promise<Availability<SnowpackObservation>> {
    return unavailable(this.id, 'No data proxy configured (VITE_API_BASE_URL is unset), so SNOTEL cannot be reached.');
  }
}

export class UnavailablePlacesProvider implements PlacesProvider {
  readonly id = 'places-unimplemented';

  async getPlaces(
    _mountain: Mountain,
    _origin: Origin,
    _kinds: PlaceKind[],
    _context: ProviderContext,
  ): Promise<Availability<Place[]>> {
    return unavailable(this.id, 'No live places source exists for this pass.');
  }
}

/**
 * Google's drive times never appear on the map: it is not a Google map, and
 * the Routes API terms (Service Specific Terms 20.2, Maps Platform ToS
 * 3.2.3(e)) forbid showing Routes content with one.
 */
export const MAP_TRAFFIC_REASON = "Drive times use live traffic, so they're in the full day plan, not on the map.";
/** A range would spend a day's routing budget per day shown. */
export const RANGE_TRAFFIC_REASON = 'Drive times use live traffic. Pick a single day in Plan to see them.';

/** Every reason for a missing drive time that the app wrote for riders, so a screen may show it as it is. */
export const RIDER_TRAFFIC_NOTES: ReadonlySet<string> = new Set([
  ...Object.values(TRAFFIC_NOTES),
  MAP_TRAFFIC_REASON,
  RANGE_TRAFFIC_REASON,
]);

/**
 * Traffic for a view that must not use Google's drive times: the map, which
 * is not a Google map (Routes API Service Specific Terms 20.2 and Maps
 * Platform ToS 3.2.3(e) forbid showing Routes content with one), and the
 * multi-day range, which would spend a whole day's routing budget on one
 * glance. Its reason is what the rider reads where a drive time would be.
 */
export class NoLiveTrafficProvider implements TrafficProvider {
  readonly id = 'traffic-not-here';

  constructor(private readonly reason: string) {}

  async getTravelCurve(
    _route: AccessRoute,
    _direction: 'outbound' | 'return',
    _context: ProviderContext,
  ): Promise<Availability<TravelCurve>> {
    return unavailable(this.id, this.reason);
  }
}

/** The same registry with Google's traffic taken out; a demo or unconfigured registry is returned as it is. */
export function withoutLiveTraffic(registry: ProviderRegistry, reason: string): ProviderRegistry {
  return registry.traffic.id === 'google-routes' ? { ...registry, traffic: new NoLiveTrafficProvider(reason) } : registry;
}
