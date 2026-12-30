import type { CorridorProfile } from '@/domain/corridor';
import { I70_MOUNTAIN } from './i70Mountain';

/** Every highway modelled bottleneck by bottleneck. A route on none of them keeps the single-curve estimate. */
export const CORRIDOR_PROFILES: readonly CorridorProfile[] = [I70_MOUNTAIN];
