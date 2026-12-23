/** Everything about a mountain the picture is built from: its own data plus a seed, so it always looks like itself. */
export interface SceneMountain {
  id: string;
  /** 0..1 share of terrain above treeline: sets the treeline and how craggy the top is. */
  alpine: number;
  verticalFt: number;
  acres: number;
}

/** The light and weather in the picture. Read from the sun's position and the forecast, never invented. */
export interface SceneSky {
  /** Degrees above the horizon. */
  sunAltitude: number;
  /** Compass degrees. The view looks north. */
  sunAzimuth: number;
  /** 0..1 */
  cloud: number;
  /** 0..1, 1 = bluebird. */
  visibility: number;
  /** Inches an hour falling right now. */
  snowfall: number;
  /** Summit wind, mph. */
  wind: number;
  /** 0..1 how far down the mountain the ground is white. */
  coverage: number;
  /** 0..1 fresh snow sitting on the trees. */
  fresh: number;
}

export interface SceneFrame {
  /** Device pixels. */
  width: number;
  height: number;
  /** Where the summit and the base area land, in device pixels from the top. */
  peakY: number;
  baseY: number;
}

export interface SceneRequest {
  mountain: SceneMountain;
  sky: SceneSky;
  frame: SceneFrame;
}

/** A point on the mountain in device pixels, with the scale things there are drawn at. */
export interface ScenePoint {
  x: number;
  y: number;
  /** Device pixels per world unit at that depth. */
  scale: number;
  visible: boolean;
}

export type RGB = [number, number, number];

export interface SceneResult {
  pixels: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  summit: ScenePoint;
  /** The base area, where the lodge goes. */
  lodge: ScenePoint;
  /** The lift line on the ground, bottom to top. */
  lift: ScenePoint[];
  /** A groomed run on the ground, top to bottom. */
  run: ScenePoint[];
  /** Colours the foreground is painted in, so it sits in the same light. */
  light: { sun: RGB; ambient: RGB; haze: RGB };
}
