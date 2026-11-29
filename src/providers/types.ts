import type { WeatherAlert } from '@/domain/alerts';
import type { DateKey } from '@/domain/dates';
import type {
  CrowdCurve,
  MountainWeather,
  OperationsReport,
  SnowHistory,
  TravelCurve,
} from '@/domain/conditions';
import type { AccessRoute, GeoPoint, Mountain, Origin } from '@/domain/mountain';
import type { ParkingInfo } from '@/domain/parking';
import type { TicketPrice } from '@/domain/pricing';
import type { Availability } from '@/domain/provenance';
import type { RoadStatus } from '@/domain/road';
import type { SnowpackObservation } from '@/domain/snowpack';
import type { MinuteOfDay } from '@/domain/time';

/**
 * Everything a provider needs to answer for a specific day. Providers are
 * pure request/response: they never reach into app state, and the UI never
 * reaches past them into a vendor SDK.
 */
export interface ProviderContext {
  /** The day being planned. */
  date: DateKey;
  /** The real "today", so providers can tell live from forecast. */
  today: DateKey;
  /** Wall-clock minute of `today`. Only meaningful when date === today. */
  now: MinuteOfDay;
  /** Days ahead of today (0 = today). Derived, but passed for convenience. */
  horizonDays: number;
}

export interface WeatherProvider {
  readonly id: string;
  getMountainWeather(
    mountain: Mountain,
    context: ProviderContext,
  ): Promise<Availability<MountainWeather>>;
  /**
   * Just the snowfall strip (five days back, five forward) for many
   * mountains at once, for the at-a-glance views. Optional: a provider that
   * can batch (Open-Meteo takes many points in one request) implements it;
   * otherwise `engine/snowOutlook.ts` falls back to `getMountainWeather`.
   * The numbers must match what `getMountainWeather` reports for the same
   * mountain, so the list and the mountain's page never disagree.
   */
  getSnowOutlooks?(
    mountains: Mountain[],
    context: ProviderContext,
  ): Promise<Record<string, Availability<SnowHistory>>>;
}

export interface TrafficProvider {
  readonly id: string;
  /**
   * Departure-time-dependent travel along a route. `direction` matters:
   * the morning and afternoon congestion profiles are not mirror images.
   */
  getTravelCurve(
    route: AccessRoute,
    direction: 'outbound' | 'return',
    context: ProviderContext,
  ): Promise<Availability<TravelCurve>>;
}

export interface MountainProvider {
  readonly id: string;
  getOperations(
    mountain: Mountain,
    context: ProviderContext,
  ): Promise<Availability<OperationsReport>>;
  getCrowdForecast(
    mountain: Mountain,
    context: ProviderContext,
  ): Promise<Availability<CrowdCurve>>;
}

/**
 * Official alerts supplement the forecast; they never replace it and the
 * engine never scores on them. `getAlerts` is allowed to return an empty,
 * *ok* list — "no active alerts" is a real, confident answer, not a failure.
 */
export interface AlertsProvider {
  readonly id: string;
  getAlerts(mountain: Mountain, context: ProviderContext): Promise<Availability<WeatherAlert[]>>;
}

/**
 * Authoritative road status, separate from what a traffic provider infers
 * from travel-time inflation. Reported per corridor (I-70, US-40, ...), since
 * that is how closures actually happen — one incident affects every mountain
 * behind it. The engine boundary (`engine/inputs.ts`) is responsible for
 * turning a `closed` status into an unusable route rather than a merely
 * worse-scoring one.
 */
export interface RoadConditionProvider {
  readonly id: string;
  getCorridorStatus(corridorId: string, context: ProviderContext): Promise<Availability<RoadStatus>>;
}

/**
 * Measured snowpack, separate from the weather model. A forecast can say how
 * much it expects to snow; only a station can say how deep the snow actually
 * is right now. The two are kept in different slots so a plan can be honest
 * about which one each number came from — see `domain/snowpack.ts`.
 */
export interface SnowpackProvider {
  readonly id: string;
  getSnowpack(mountain: Mountain, context: ProviderContext): Promise<Availability<SnowpackObservation>>;
  /**
   * Many mountains at once, for the cross-mountain Snow view. Optional: the
   * Snow view falls back to `getSnowpack` per mountain. Mountains with no
   * station may be left out of the result.
   */
  getSnowpacks?(mountains: Mountain[], context: ProviderContext): Promise<Record<string, Availability<SnowpackObservation>>>;
}

/**
 * Ticket pricing is its own upstream: a resort's commerce system has nothing
 * to do with its lift-status feed, and one will go live long before the other.
 * Keeping it behind its own interface means a real pricing integration lands
 * without touching the UI or the optimiser.
 */
export interface PricingProvider {
  readonly id: string;
  getTicketPrice(
    mountain: Mountain,
    context: ProviderContext,
  ): Promise<Availability<TicketPrice>>;
}

/**
 * Parking is its own upstream, same reasoning as `PricingProvider`: a
 * resort's lot/reservation system has nothing to do with its lift-status
 * feed. No live per-lot occupancy source exists for any resort in this
 * dataset today (see `data/parkingInfo.ts`) — a real implementation of this
 * interface is free to return genuine live occupancy the moment one exists;
 * nothing upstream has to change.
 */
export interface ParkingProvider {
  readonly id: string;
  getParkingInfo(mountain: Mountain, context: ProviderContext): Promise<Availability<ParkingInfo>>;
}

export type PlaceKind =
  | 'coffee'
  | 'breakfast'
  | 'gas'
  | 'lunch'
  | 'apres'
  | 'dinner'
  | 'lodging';

export interface Place {
  id: string;
  name: string;
  kind: PlaceKind;
  /** Where it sits in the day: on the way up, at the mountain, on the way home. */
  leg: 'outbound' | 'mountain' | 'return';
  detourMinutes: number;
  note: string;
}

/**
 * Après / fuel stops are downstream of the ski-day call, never the point of it.
 * The interface exists so the day ecosystem can grow without reshaping the core.
 */
export interface PlacesProvider {
  readonly id: string;
  getPlaces(
    mountain: Mountain,
    origin: Origin,
    kinds: PlaceKind[],
    context: ProviderContext,
  ): Promise<Availability<Place[]>>;
}

/** One mountain a ranking wants live drive times for: the mountain, and the route it would be driven on. */
export interface ContenderRequest {
  mountain: Mountain;
  route: AccessRoute;
}

/** Live curves for some of the contenders asked about (best first): `curves[i]` is null where none were bought. */
export interface ContenderCurves {
  /** How many contenders the budget allowed, from the front of the list. */
  granted: number;
  curves: ({ outbound: Availability<TravelCurve>; inbound: Availability<TravelCurve> } | null)[];
  /** Why some or all got no live curve, in the rider's words; null when all did. */
  reason: string | null;
}

/**
 * Stage two of a live ranking: live, traffic-aware drive curves for a
 * ranking's best few mountains, from the rider's actual starting point. The
 * server decides how many the day's budget allows. Absent in demo mode, where
 * every curve is already a full one.
 */
export interface ContenderTrafficProvider {
  readonly id: string;
  getContenderCurves(origin: GeoPoint, contenders: ContenderRequest[], context: ProviderContext): Promise<ContenderCurves>;
}

export interface ProviderRegistry {
  weather: WeatherProvider;
  traffic: TrafficProvider;
  mountain: MountainProvider;
  pricing: PricingProvider;
  places: PlacesProvider;
  alerts: AlertsProvider;
  roads: RoadConditionProvider;
  parking: ParkingProvider;
  snowpack: SnowpackProvider;
  /** Live curves for a ranking's contenders (live mode with a proxy only). */
  contenders?: ContenderTrafficProvider;
  /**
   * True when any provider *slot* in this bundle is a demo implementation —
   * a configuration-time fact, decided when the registry was assembled. It is
   * deliberately not the same claim as "this specific request returned live
   * data": that per-value claim lives on each `Provenance` and is what the UI
   * actually renders. This flag exists for the coarse cases (the whole-bundle
   * demo badge on the homepage) where per-field nuance would be noise.
   */
  usingDemoData: boolean;
  label: string;
}
