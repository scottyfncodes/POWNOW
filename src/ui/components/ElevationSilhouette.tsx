import { useRef } from 'react';
import type { Mountain } from '@/domain/mountain';
import type { SceneMoment } from '@/scene/conditions';
import { MountainScene } from './MountainScene';

export interface ElevationSilhouetteProps {
  mountain: Mountain;
}

/**
 * One scale for every mountain in the dataset, so they compare honestly: each
 * stands on the same base line, and the tallest verticals (Telluride and
 * Snowmass, just over 4,400 feet) nearly fill the figure. Percent from the top.
 */
const FULL_VERTICAL_FT = 4500;
const BASE_AT = 84;
const FULL_HEIGHT = 56;

/** The same clear mid-morning for every mountain: here the light is for reading the shape, not today's weather. */
const SURVEY_LIGHT: SceneMoment = {
  sky: { sunAltitude: 22, sunAzimuth: 132, cloud: 0, visibility: 1, snowfall: 0, wind: 0, coverage: 1, fresh: 0.1 },
  liftsTurning: false,
};

/**
 * The mountain's real base, summit and vertical, its height on a fixed
 * dataset-wide scale, so Vail's 3,450′ and Eldora's 1,600′ look as different as they are.
 * Decorative only in shape; every number it labels is the mountain's own data.
 */
export function ElevationSilhouette({ mountain }: ElevationSilhouetteProps) {
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const { elevations } = mountain;
  const height = Math.max(0.08, Math.min(1, elevations.verticalFt / FULL_VERTICAL_FT)) * FULL_HEIGHT;
  const summit = BASE_AT - height;

  return (
    <figure className="elevation" aria-label={`Base ${elevations.baseFt.toLocaleString()} feet, summit ${elevations.summitFt.toLocaleString()} feet, ${elevations.verticalFt.toLocaleString()} feet of vertical`}>
      <MountainScene mountain={mountain} moment={SURVEY_LIGHT} windowRef={spanRef} ground="#0a0f17" className="elevation-scene" />
      <span ref={spanRef} className="elevation-span" style={{ top: `${summit}%`, height: `${height}%` }} aria-hidden="true" />
      <figcaption className="elevation-labels">
        <span className="elevation-label is-summit" style={{ top: `${summit}%` }}>
          <span className="numeral">{elevations.summitFt.toLocaleString()}′</span> summit
        </span>
        <span className="elevation-label is-base" style={{ top: `${BASE_AT}%` }}>
          <span className="numeral">{elevations.baseFt.toLocaleString()}′</span> base
        </span>
        <span className="elevation-vertical">
          <span className="numeral">{elevations.verticalFt.toLocaleString()}′</span>
          <span>vertical</span>
        </span>
      </figcaption>
    </figure>
  );
}
