import { corridorFor, CORRIDOR_REGION } from '@/data/corridors';
import type { RoadStretch } from '@/domain/corridor';
import type { RoadStatus } from '@/domain/road';
import { type Availability, unavailable } from '@/domain/provenance';
import type { ProviderContext, RoadConditionProvider } from '@/providers/types';
import { CALTRANS_ROUTES } from './caltransRoad';
import { CDOT_ROUTES } from './cotripRoad';
import { UDOT_ROUTES } from './udotRoad';

/**
 * Road reports, one state agency per corridor. Each corridor goes to the
 * agency that reports its roads, and only that one: CDOT for Colorado,
 * Caltrans for California, UDOT for Utah. An agency that is down, slow or misbehaving makes
 * its own corridors unavailable and nothing else; a ranking never waits on, or
 * breaks for, a road feed (`engine/inputs.ts` treats unavailable as "no
 * report", which leaves the plain route estimate in place).
 *
 * UDOT needs a registered Developer API key on the server; until one is set,
 * Utah corridors say they are not connected. New Mexico has no published API
 * (docs/data-sources-and-permissions.md), so its corridors say the same. A
 * missing report is never read as good roads.
 */
export const NOT_CONNECTED: Record<string, string> = {
  utah: 'Utah road reports (UDOT) are not connected yet.',
  'new-mexico': 'New Mexico road reports are not connected yet.',
};

/** Which state's agency reports a region's roads, for the regions with no connected source. */
const STATE_OF_REGION: Record<string, string> = {
  wasatch: 'utah',
  'southern-utah': 'utah',
  'northern-new-mexico': 'new-mexico',
  'southern-new-mexico': 'new-mexico',
};

export interface RoadSources {
  cdot?: RoadConditionProvider;
  caltrans?: RoadConditionProvider;
  udot?: RoadConditionProvider;
}

export class RoadReportsProvider implements RoadConditionProvider {
  readonly id = 'road-reports';

  constructor(private readonly sources: RoadSources) {}

  async getCorridorStatus(corridorId: string, context: ProviderContext, stretch?: RoadStretch): Promise<Availability<RoadStatus>> {
    const source = this.sourceFor(corridorId);
    if (typeof source === 'string') return unavailable(this.id, source);
    try {
      return await source.getCorridorStatus(corridorId, context, stretch);
    } catch (error) {
      return unavailable(source.id, error instanceof Error ? error.message : 'Road report request failed.');
    }
  }

  /** The agency provider for a corridor, or why there is none. */
  private sourceFor(corridorId: string): RoadConditionProvider | string {
    if (CDOT_ROUTES[corridorId]) return this.sources.cdot ?? 'Colorado road reports (CDOT) are switched off.';
    if (CALTRANS_ROUTES[corridorId]) return this.sources.caltrans ?? 'California road reports (Caltrans) are switched off.';
    if (UDOT_ROUTES[corridorId]) return this.sources.udot ?? NOT_CONNECTED.utah!;
    const state = STATE_OF_REGION[CORRIDOR_REGION[corridorId] ?? ''] ?? '';
    return NOT_CONNECTED[state] ?? `No state road report covers ${corridorFor(corridorId).name}.`;
  }
}
