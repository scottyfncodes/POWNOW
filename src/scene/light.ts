import type { Noise } from './noise';
import type { RGB, SceneSky } from './types';

/** One moment's light, in linear colour. */
export interface SceneLight {
  /** Unit vector towards the light: x east, y up, z north. */
  direction: [number, number, number];
  sun: RGB;
  sunStrength: number;
  ambient: RGB;
  haze: RGB;
  /** Haze per unit of distance. */
  fog: number;
  zenith: RGB;
  middle: RGB;
  horizon: RGB;
  /** 0..1 how many stars show. */
  stars: number;
}

const RAD = Math.PI / 180;
const linear = (hex: string): RGB => {
  const n = parseInt(hex, 16);
  const channel = (v: number) => Math.pow(v / 255, 2.2);
  return [channel(n >> 16), channel((n >> 8) & 255), channel(n & 255)];
};

interface Key {
  altitude: number;
  zenith: RGB;
  middle: RGB;
  horizon: RGB;
  sun: RGB;
  strength: number;
  ambient: RGB;
}

/*
 * The day in keys, by the sun's height. High-altitude skies are dark
 * overhead even at noon, which is also what keeps white type readable over
 * every one of them.
 */
const KEYS: Key[] = [
  { altitude: -14, zenith: linear('040a17'), middle: linear('0a1830'), horizon: linear('1b3354'), sun: linear('9db8e6'), strength: 0.3, ambient: linear('3a5484') },
  { altitude: -7, zenith: linear('081430'), middle: linear('1b2f60'), horizon: linear('6f6590'), sun: linear('b4b6e4'), strength: 0.26, ambient: linear('4d649c') },
  { altitude: -2, zenith: linear('0e2150'), middle: linear('3a4c88'), horizon: linear('d78f80'), sun: linear('ff9f86'), strength: 0.42, ambient: linear('6a7bb2') },
  { altitude: 3, zenith: linear('0f2f68'), middle: linear('3f6aa6'), horizon: linear('f0b68e'), sun: linear('ffb27c'), strength: 1.05, ambient: linear('5f7cb4') },
  { altitude: 12, zenith: linear('0c376f'), middle: linear('2c6aa8'), horizon: linear('a9c8dc'), sun: linear('ffe2bd'), strength: 1.25, ambient: linear('5a82bc') },
  { altitude: 28, zenith: linear('0a3a78'), middle: linear('2468ad'), horizon: linear('8dbbdc'), sun: linear('fff3e0'), strength: 1.35, ambient: linear('5c88c2') },
];

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function skyLight(sky: SceneSky): SceneLight {
  const altitude = Math.max(KEYS[0]!.altitude, Math.min(KEYS[KEYS.length - 1]!.altitude, sky.sunAltitude));
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1]!.altitude < altitude) i++;
  const a = KEYS[i]!;
  const b = KEYS[i + 1]!;
  const t = clamp01((altitude - a.altitude) / (b.altitude - a.altitude));

  // Cloud takes the colour out of the sky and the direction out of the light; it never brightens the top.
  const cloud = clamp01(sky.cloud);
  const heavy = clamp01(cloud * 1.15 - 0.1) * (0.8 + 0.2 * (1 - sky.visibility));
  const day = clamp01((altitude + 8) / 14);
  const overcast = (dark: string, lit: string) => mix(linear(dark), linear(lit), day);

  const night = altitude < -4;
  // After dark the moon stands high over the viewer's left shoulder; otherwise the light is where the sun is.
  const azimuth = night ? 215 : sky.sunAzimuth;
  const elevation = night ? 34 : Math.max(5, Math.min(52, sky.sunAltitude));
  const fogBase = 0.016 + 0.02 * cloud;
  const fogStorm = Math.pow(1 - clamp01(sky.visibility), 1.25) * 0.24;
  const horizon = mix(mix(a.horizon, b.horizon, t), overcast('27384f', '8b9db1'), heavy);
  const middle = mix(mix(a.middle, b.middle, t), overcast('131f33', '53667e'), heavy);

  return {
    direction: [Math.sin(azimuth * RAD) * Math.cos(elevation * RAD), Math.sin(elevation * RAD), Math.cos(azimuth * RAD) * Math.cos(elevation * RAD)],
    sun: mix(a.sun, b.sun, t),
    sunStrength: (a.strength + (b.strength - a.strength) * t) * (1 - 0.7 * heavy),
    ambient: mix(mix(a.ambient, b.ambient, t), overcast('3f567c', '97aac4'), heavy),
    haze: mix(middle, horizon, 0.62),
    fog: fogBase + fogStorm,
    zenith: mix(mix(a.zenith, b.zenith, t), overcast('080f1c', '2b3a4f'), heavy),
    middle,
    horizon,
    stars: clamp01((-altitude - 5) / 7) * (1 - heavy),
  };
}

/** The sky at a view direction: `u` across, `rise` from 0 at the horizon to 1 at the top of the picture. */
export function skyAt(light: SceneLight, sky: SceneSky, noise: Noise, u: number, rise: number, out: RGB, px: number, py: number): void {
  const v = rise < 0 ? 0 : rise;
  const low = Math.exp(-v * 5.2);
  const high = clamp01((v - 0.12) / 0.75);
  const lift = high * high * (3 - 2 * high);
  for (let c = 0; c < 3; c++) {
    const body = light.middle[c]! + (light.zenith[c]! - light.middle[c]!) * lift;
    out[c] = body + (light.horizon[c]! - body) * low;
  }

  // Cloud: long banks near the horizon that break up overhead, lit from below at the ends of the day.
  if (sky.cloud > 0.06) {
    const x = (u * 2.4) / (0.35 + v);
    const y = 3.2 / (0.3 + v);
    const warp = noise.at(x * 0.6 + 3, y * 0.7) * 0.9;
    const n =
      0.55 * noise.at(x * 0.8 + warp, y * 1.5 + 8) +
      0.27 * noise.at(x * 1.9 + warp, y * 3.1) +
      0.13 * noise.at(x * 4.1, y * 6.4 + warp) +
      0.07 * noise.at(x * 8.6, y * 12.2);
    const edge = 0.5 - sky.cloud * 0.95;
    const dense = clamp01((n - edge) / 0.42) * (0.35 + 0.55 * sky.cloud);
    const under = clamp01(0.55 + n * 0.9);
    for (let c = 0; c < 3; c++) {
      const lit = (light.horizon[c]! * 0.62 + light.ambient[c]! * 0.24) * (0.55 + 0.55 * low);
      const shadow = light.middle[c]! * 0.62;
      out[c] = out[c]! + (shadow + (lit - shadow) * under - out[c]!) * dense * (1 - 0.35 * lift);
    }
  }

  if (light.stars > 0) {
    // One star per cell at most, placed and sized by a hash of the cell.
    const cell = 11;
    const cx = Math.floor(px / cell);
    const cy = Math.floor(py / cell);
    let h = Math.imul(cx * 374761393 + cy * 668265263, 1274126177);
    h = (h ^ (h >>> 13)) >>> 0;
    if (h % 9 === 0) {
      const sx = cx * cell + 2 + ((h >>> 5) % 7);
      const sy = cy * cell + 2 + ((h >>> 9) % 7);
      const size = 0.55 + ((h >>> 14) % 100) / 130;
      const d = Math.hypot(px + 0.5 - sx, py + 0.5 - sy);
      const glow = clamp01(size - d * 0.75) * light.stars * clamp01(v * 3 - 0.25) * (0.35 + ((h >>> 20) % 100) / 150);
      out[0] += glow * 0.8;
      out[1] += glow * 0.88;
      out[2] += glow;
    }
  }

  // A pixel of noise hides banding across long gradients.
  const dither = ((Math.imul(px * 73856093, 1) ^ Math.imul(py * 19349663, 1)) & 255) / 255 - 0.5;
  for (let c = 0; c < 3; c++) out[c] = out[c]! * (1 + dither * 0.03);
}
