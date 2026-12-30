import type { CorridorSegment } from '@/domain/corridor';
import { type Availability, ok, unavailable } from '@/domain/provenance';
import type { CorridorTimesProvider, ProviderContext } from '@/providers/types';
import { cachedJson } from './fetchCache';

const TTL_MS = 2 * 60 * 1000;

interface TravelTimesResponse {
  segments?: CorridorSegment[];
  checkedAt?: string;
}

const isSegment = (value: Partial<CorridorSegment> | null | undefined): value is CorridorSegment =>
  typeof value?.id === 'string' &&
  typeof value.name === 'string' &&
  typeof value.route === 'string' &&
  Number.isFinite(value.fromMarker) &&
  Number.isFinite(value.toMarker) &&
  Number.isFinite(value.minutes) &&
  Number.isFinite(Date.parse(value.updatedAt ?? ''));

/**
 * CDOT's measured travel times for the stretches it publishes, via the proxy
 * (`GET /api/travel-times`). The one live drive-time source every rider gets
 * without a tap. Each is a stretch of highway, never a door-to-door drive;
 * `engine/corridor.ts` decides which one lies on a rider's route.
 */
export class CdotTravelTimesProvider implements CorridorTimesProvider {
  readonly id = 'cdot-travel-times';

  constructor(private readonly options: { apiBaseUrl: string }) {}

  async getSegments(context: ProviderContext): Promise<Availability<CorridorSegment[]>> {
    if (context.horizonDays > 0) return unavailable(this.id, 'A travel time is a right-now fact; CDOT does not report future days.');
    let payload: TravelTimesResponse;
    let fetchedAt: number;
    try {
      const result = await cachedJson<TravelTimesResponse>(`${this.options.apiBaseUrl}/api/travel-times`, { timeoutMs: 8000, ttlMs: TTL_MS });
      payload = result.value;
      fetchedAt = result.fetchedAt;
    } catch (error) {
      return unavailable(this.id, error instanceof Error ? error.message : 'CDOT request failed.');
    }
    if (!Array.isArray(payload.segments)) return unavailable(this.id, 'The travel-times proxy returned a shape this provider does not recognize.');
    const checked = Date.parse(payload.checkedAt ?? '');
    return ok(payload.segments.filter(isSegment), {
      source: 'live',
      observation: 'observed',
      confidence: 'high',
      provider: this.id,
      horizonDays: 0,
      // The proxy's own fetch, which its cache can make a couple of minutes older than ours.
      fetchedAt: new Date(Number.isFinite(checked) ? checked : fetchedAt).toISOString(),
      validUntil: new Date(fetchedAt + 10 * 60 * 1000).toISOString(),
      attribution: 'Highway stretches only, never a whole drive.',
    });
  }
}
