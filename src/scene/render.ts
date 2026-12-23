import { createNoise, hashString, rng, type Noise } from './noise';
import { skyAt, skyLight } from './light';
import type { RGB, SceneMountain, ScenePoint, SceneRequest, SceneResult } from './types';

/**
 * Draws one mountain, once.
 *
 * A height field is laid out on a fan of rays from the camera, so its detail
 * is spent where the picture needs it, then each pixel column is walked near
 * to far. That gives true perspective, cast shadows, ridgelines in front of
 * ridgelines and trees that stand behind the right slope, for one short burst
 * of arithmetic in a worker and nothing at all afterwards: no 3D library, no
 * GPU context, no frame loop.
 *
 * World units: x right, y up, z into the picture (north). The main massif
 * stands at z = 6 and is about 1.6 high.
 */
const PEAK_Z = 6;
const BASE_Z = 3.3;
const CAMERA_Y = 0.42;
const NEAR = 1.7;
const FAR = 25;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

interface Peak {
  x: number;
  z: number;
  height: number;
  radius: number;
}

export interface Terrain {
  peaks: Peak[];
  summitHeight: number;
  height(x: number, z: number): number;
  runs: { x(z: number): number; width: number; top: number; bottom: number }[];
  lift: { x0: number; z0: number; x1: number; z1: number };
  lodge: { x: number; z: number };
}

/** The mountain's shape, from its own numbers and a seed made of its name. */
export function createTerrain(mountain: SceneMountain, noise: Noise): Terrain {
  const random = rng(hashString(`${mountain.id}:shape`));
  const crag = 0.3 + 0.7 * clamp01(mountain.alpine * 1.5);
  // Big vertical stands taller against its own width; big acreage spreads sideways.
  const steep = clamp01((mountain.verticalFt - 900) / 3200);
  const spread = clamp01(mountain.acres / 5500);

  const mainHeight = 1.32 + steep * 0.3;
  const mainX = (random() - 0.5) * 0.7;
  const peaks: Peak[] = [{ x: mainX, z: PEAK_Z, height: mainHeight, radius: 2.15 + spread * 0.7 - steep * 0.25 }];
  const shoulders = 2 + Math.round(spread * 3);
  let side = random() < 0.5 ? -1 : 1;
  for (let i = 0; i < shoulders; i++) {
    const reach = 0.95 + i * 0.62 + random() * 0.55;
    peaks.push({
      x: mainX + side * reach,
      z: PEAK_Z + 0.2 + random() * 1.3,
      height: mainHeight * (0.56 + random() * 0.33) * (1 - i * 0.05),
      radius: 1.35 + random() * 0.9,
    });
    side = -side;
  }

  const d = { dx: 0, dy: 0 };
  const ox = random() * 200;
  const oz = random() * 200;

  /** Eroded ridges: each octave fades where the ones before it are already steep, which is what cuts gullies. */
  const ridges = (x: number, z: number, octaves: number): number => {
    let px = x * 0.92 + ox;
    let pz = z * 0.92 + oz;
    let amplitude = 1;
    let total = 0;
    let gx = 0;
    let gz = 0;
    for (let i = 0; i < octaves; i++) {
      const n = noise.sample(px, pz, d);
      const s = n < 0 ? -1 : 1;
      gx += d.dx * -s * amplitude;
      gz += d.dy * -s * amplitude;
      total += (amplitude * (1 - 2 * Math.abs(n))) / (1 + 0.42 * (gx * gx + gz * gz));
      const rx = 1.62 * px + 1.18 * pz;
      pz = -1.18 * px + 1.62 * pz;
      px = rx;
      amplitude *= 0.5;
    }
    return total;
  };

  const height = (x: number, z: number): number => {
    const wx = x + 0.2 * noise.at(x * 0.9 + 7, z * 0.9 + 3);
    const wz = z + 0.2 * noise.at(x * 0.9 + 31, z * 0.9 + 17);
    let mass = 0;
    for (const peak of peaks) {
      const dx = wx - peak.x;
      const dz = (wz - peak.z) * (wz < peak.z ? 0.82 : 1);
      const r = Math.sqrt(dx * dx + dz * dz + 0.004) / peak.radius;
      if (r >= 1) continue;
      const cone = 1 - r;
      const h = peak.height * (cone * 0.62 + cone * cone * 0.38);
      // Smooth union, so shoulders grow out of the massif instead of intersecting it.
      const k = 0.16;
      const m = Math.max(k - Math.abs(mass - h), 0) / k;
      mass = Math.max(mass, h) + m * m * k * 0.25;
    }
    const high = smooth(0.05, 0.8, mass / mainHeight);
    const detail = ridges(x, z, z > 9.5 ? 5 : 8);
    let h = mass + detail * (0.05 + 0.3 * high * (0.55 + 0.45 * crag) * (1 - 0.45 * smooth(0.82, 1, mass / mainHeight)));
    // The ranges behind: other mountains, further off, that the haze takes.
    const back = smooth(8.8, 12.5, z);
    if (back > 0) h += back * (0.62 + 0.5 * ridges(x * 0.42 + 40, z * 0.42, 6)) * (z / 11);
    // The valley the base area sits in.
    return h * smooth(1.6, 4.6, z) + 0.02 * noise.at(x * 3, z * 3);
  };

  const base = { x: mainX * 0.4 + (random() - 0.5) * 0.35, z: BASE_Z };
  // Cut the way trails are: fanning off the upper mountain, bending with the fall line, some joining, some
  // stopping short. The middle one always runs top to bottom, for the groomer.
  const runs = Array.from({ length: 7 }, (_, i) => {
    const lane = i === 2 ? 0 : (i < 2 ? i - 2 : i - 2.6) * 0.62 + (random() - 0.5) * 0.4;
    const foot = base.x + lane * (0.3 + random() * 0.55);
    const head = mainX + lane * (0.12 + random() * 0.5);
    const belly = lane * (0.2 + random() * 0.45);
    const phase = random() * 6.28;
    const bend = 3 + random() * 2.6;
    const wobble = 0.05 + random() * 0.1;
    return {
      width: i === 2 ? 0.07 : 0.026 + random() * 0.034,
      top: PEAK_Z - 0.2 - (i === 2 ? 0 : random() * 1.1),
      bottom: i === 2 ? BASE_Z - 0.1 : BASE_Z + random() * 0.55,
      x: (z: number) => {
        const t = clamp01((z - base.z) / (PEAK_Z - base.z));
        return foot + (head - foot) * t + belly * Math.sin(Math.PI * t) + wobble * Math.sin(z * bend + phase) + 0.03 * Math.sin(z * 11 + phase * 2);
      },
    };
  });
  const liftSide = random() < 0.5 ? -1 : 1;
  const lift = { x0: base.x + liftSide * 0.12, z0: BASE_Z + 0.05, x1: mainX + liftSide * 0.1, z1: PEAK_Z - 0.55 };

  const lodge = { x: lift.x0 + liftSide * 0.2, z: BASE_Z - 0.08 };

  return { peaks, summitHeight: mainHeight, height, runs, lift, lodge };
}

export function renderScene({ mountain, sky, frame }: SceneRequest): SceneResult {
  const { width: W, height: H } = frame;
  const noise = createNoise(hashString(mountain.id));
  const terrain = createTerrain(mountain, noise);
  const light = skyLight(sky);

  // Rows from slopes: y = horizon - f * (Y - camera) / z, solved so the summit and the base land where asked.
  const summitWorld = terrain.summitHeight * 1.06;
  const focal = Math.max(1, frame.baseY - frame.peakY) / ((summitWorld - CAMERA_Y) / PEAK_Z + CAMERA_Y / BASE_Z);
  const horizon = frame.peakY + (focal * (summitWorld - CAMERA_Y)) / PEAK_Z;

  // ---- the fan: columns are view directions, rows are depths (dense through the massif)
  const uMax = (W / 2 / focal) * 1.3;
  const columns = Math.min(620, Math.max(96, Math.ceil(W * 0.62)));
  const depths: number[] = [];
  for (let z = NEAR; z < FAR; ) {
    depths.push(z);
    z += z < 3 ? 0.03 : z < 8 ? 0.0165 : z < 11 ? 0.05 : 0.14;
  }
  const rows = depths.length;
  const du = (2 * uMax) / (columns - 1);
  const field = new Float32Array(columns * rows);
  for (let k = 0; k < rows; k++) {
    const z = depths[k]!;
    for (let c = 0; c < columns; c++) field[k * columns + c] = terrain.height((c * du - uMax) * z, z);
  }
  const rowOf = (z: number): number => {
    let lo = 0;
    let hi = rows - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (depths[mid]! <= z) lo = mid;
      else hi = mid;
    }
    return lo + (z - depths[lo]!) / (depths[hi]! - depths[lo]!);
  };
  const ground = terrain.height;

  // ---- slope, cast shadow and hollow shading, once per grid point
  const nx = new Float32Array(columns * rows);
  const nz = new Float32Array(columns * rows);
  const shade = new Float32Array(columns * rows);
  const hollow = new Float32Array(columns * rows);
  const [lx, ly, lz] = light.direction;
  // A direct index per depth, so the shadow march never searches.
  const rowLookup = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) rowLookup[i] = rowOf(NEAR + ((FAR - NEAR) * i) / 1023);
  const fieldAt = (x: number, z: number): number => {
    if (z <= NEAR || z >= FAR - 0.2) return -1;
    const c = (x / z + uMax) / du;
    if (c < 0 || c >= columns - 1) return -1;
    const k = rowLookup[((z - NEAR) / (FAR - NEAR) * 1023) | 0]!;
    return field[(k | 0) * columns + (c | 0)]!;
  };
  for (let k = 0; k < rows; k++) {
    const z = depths[k]!;
    const k0 = Math.max(0, k - 1);
    const k1 = Math.min(rows - 1, k + 1);
    const dz = depths[k1]! - depths[k0]!;
    for (let c = 0; c < columns; c++) {
      const i = k * columns + c;
      const c0 = Math.max(0, c - 1);
      const c1 = Math.min(columns - 1, c + 1);
      const hx = (field[k * columns + c1]! - field[k * columns + c0]!) / ((c1 - c0) * du * z);
      nx[i] = -hx;
      nz[i] = -((field[k1 * columns + c]! - field[k0 * columns + c]!) / dz - (c * du - uMax) * hx);
      const r = Math.max(2, Math.round(0.09 / (du * z)));
      const wide = field[k * columns + Math.max(0, c - r)]! + field[k * columns + Math.min(columns - 1, c + r)]! + field[Math.max(0, k - 6) * columns + c]! + field[Math.min(rows - 1, k + 6) * columns + c]!;
      hollow[i] = clamp01(1 - Math.max(0, wide / 4 - field[i]!) * 9);
    }
  }
  if (light.sunStrength > 0.01) {
    // Every other point is enough: shadows are read back interpolated.
    for (let k = 0; k < rows; k += 2) {
      const z = depths[k]!;
      if (z > 12) {
        shade.fill(1, k * columns);
        break;
      }
      for (let c = 0; c < columns; c += 2) {
        const h = field[k * columns + c]!;
        const x = (c * du - uMax) * z;
        let open = 1;
        let step = 0.05;
        for (let t = 0.05; t < 3.2 && open > 0; t += step) {
          const ray = h + ly * t;
          if (ray > 1.9) break;
          const over = ray - fieldAt(x + lx * t, z + lz * t);
          if (over < 0.035 * t + 0.012) open = Math.min(open, clamp01(over / (0.035 * t + 0.012)));
          step *= 1.09;
        }
        shade[k * columns + c] = open;
        if (c + 1 < columns) shade[k * columns + c + 1] = open;
        if (k + 1 < rows) {
          shade[(k + 1) * columns + c] = open;
          if (c + 1 < columns) shade[(k + 1) * columns + c + 1] = open;
        }
      }
    }
  }

  // ---- paint
  const pixels = new Uint8ClampedArray(new ArrayBuffer(W * H * 4));
  const depthBuffer = new Float32Array(W * H).fill(1e9);
  const treeline = terrain.summitHeight * (0.94 - 0.62 * clamp01(mountain.alpine * 1.15));
  const snowline = terrain.summitHeight * (1 - sky.coverage) * 1.05;
  const colour: RGB = [0, 0, 0];

  const onRun = (x: number, z: number): number => {
    let on = 0;
    for (const run of terrain.runs) {
      if (z > run.top || z < run.bottom) continue;
      const edge = Math.abs(x - run.x(z)) / (run.width * (1 + 0.45 * noise.at(run.top * 9, z * 2.6)));
      if (edge < 1.25) on = Math.max(on, 1 - smooth(0.8 + 0.2 * noise.at(x * 19, z * 19), 1.25, edge));
    }
    // The lift line is cut through the trees too, and the base area is open ground.
    const { x0, z0, x1, z1 } = terrain.lift;
    const along = (z - z0) / (z1 - z0);
    if (along > -0.02 && along < 1.01) on = Math.max(on, 1 - smooth(0.024, 0.036, Math.abs(x - (x0 + (x1 - x0) * along))));
    const apron = Math.hypot((x - terrain.lodge.x) / 0.36, (z - terrain.lodge.z) / 0.3);
    return Math.max(on, 1 - smooth(0.75, 1, apron));
  };
  const forestAt = (x: number, z: number, h: number, slope: number): number => {
    if (z > 9 || h > treeline + 0.12) return 0;
    const patch = noise.at(x * 2.3 + 90, z * 2.3) * 0.5 + noise.at(x * 6 + 12, z * 6) * 0.3;
    const below = smooth(0.1, -0.16, h - treeline - patch * 0.13);
    return below * clamp01(1.25 + patch - slope * 0.5) * smooth(2.3, 2.7, z);
  };

  const shadePoint = (cf: number, kf: number, x: number, z: number, h: number): void => {
    const c = Math.min(columns - 2, cf | 0);
    const k = Math.min(rows - 2, kf | 0);
    const fc = cf - c;
    const fk = kf - k;
    const i = k * columns + c;
    const w00 = (1 - fc) * (1 - fk);
    const w10 = fc * (1 - fk);
    const w01 = (1 - fc) * fk;
    const w11 = fc * fk;
    let gx = nx[i]! * w00 + nx[i + 1]! * w10 + nx[i + columns]! * w01 + nx[i + columns + 1]! * w11;
    let gz = nz[i]! * w00 + nz[i + 1]! * w10 + nz[i + columns]! * w01 + nz[i + columns + 1]! * w11;
    const lit = shade[i]! * w00 + shade[i + 1]! * w10 + shade[i + columns]! * w01 + shade[i + columns + 1]! * w11;
    const ao = hollow[i]! * w00 + hollow[i + 1]! * w10 + hollow[i + columns]! * w01 + hollow[i + columns + 1]! * w11;
    const slope = Math.sqrt(gx * gx + gz * gz);

    const run = z < 6.2 ? onRun(x, z) : 0;
    const forest = forestAt(x, z, h, slope) * (1 - run);
    const near = smooth(2.2, 3.2, z);
    const grain = noise.at(x * 26 + 5, z * 26 + h * 30) * near;
    const fine = noise.at(x * 61, z * 40 + h * 70) * near;
    // Rock breaks through where it is too steep to hold snow, in bands that follow the strata.
    const strata = noise.at(x * 5, h * 24 + noise.at(x * 3, z * 3) * 2.5);
    const steepness = slope + strata * 0.34 + grain * 0.2;
    const rock = smooth(1.25, 1.75, steepness) * (1 - run);
    const bare = smooth(snowline + 0.06, snowline - 0.1, h + grain * 0.07 + slope * -0.08) * (1 - run * (sky.coverage >= 0.2 ? 1 : 0));

    const bump = 0.16 * (1 - run) + 0.3 * rock;
    gx += grain * bump + fine * bump * 0.7;
    gz += fine * bump;
    const inv = 1 / Math.sqrt(1 + gx * gx + gz * gz);
    const facing = Math.max(0, (gx * lx + ly + gz * lz) * inv);
    const skyward = 0.55 + 0.45 * inv;

    // Albedo: snow, rock, bare ground, forest floor.
    let r = 0.93;
    let g = 0.955;
    let b = 0.985;
    if (run > 0) {
      const cord = 1 - 0.035 * run;
      r *= cord;
      g *= cord;
    }
    const tone = 0.24 + strata * 0.06 + grain * 0.05;
    if (bare > 0) {
      const meadow = smooth(treeline + 0.1, treeline - 0.15, h);
      r += (tone * (1.12 - 0.42 * meadow) - r) * bare;
      g += (tone * (1.02 + 0.06 * meadow) - g) * bare;
      b += (tone * (0.92 - 0.42 * meadow) - b) * bare;
    }
    const dusting = 1 - 0.35 * sky.fresh;
    r += (tone * 1.06 - r) * rock * dusting;
    g += (tone * 1.02 - g) * rock * dusting;
    b += (tone * 1.06 - b) * rock * dusting;
    const cover = forest * (0.86 + 0.12 * fine);
    r += (0.03 + 0.05 * sky.fresh - r) * cover;
    g += (0.05 + 0.055 * sky.fresh - g) * cover;
    b += (0.055 + 0.07 * sky.fresh - b) * cover;

    const direct = facing * lit * light.sunStrength;
    const fill = skyward * (0.32 + 0.68 * ao);
    const sr = r * (light.sun[0] * direct + light.ambient[0] * fill);
    const sg = g * (light.sun[1] * direct + light.ambient[1] * fill);
    const sb = b * (light.sun[2] * direct + light.ambient[2] * fill);
    const haze = hazeAt(z, h);
    colour[0] = sr + (light.haze[0] - sr) * haze;
    colour[1] = sg + (light.haze[1] - sg) * haze;
    colour[2] = sb + (light.haze[2] - sb) * haze;
  };
  const hazeAt = (z: number, h: number): number => {
    const reach = Math.max(0, z - 2.4);
    const thick = light.fog * (1.15 - 0.3 * clamp01(h / terrain.summitHeight));
    return Math.min(0.97, 1 - Math.exp(-reach * thick));
  };

  const put = (at: number, r: number, g: number, b: number): void => {
    // A gentle shoulder, so sunlit snow keeps its modelling instead of clipping flat.
    pixels[at] = tonemap(r);
    pixels[at + 1] = tonemap(g);
    pixels[at + 2] = tonemap(b);
    pixels[at + 3] = 255;
  };

  const skyColour: RGB = [0, 0, 0];
  for (let px = 0; px < W; px++) {
    const u = (px + 0.5 - W / 2) / focal;
    const cf = (u + uMax) / du;
    const c = Math.min(columns - 2, cf | 0);
    const fc = cf - c;
    let top = H; // first row still empty, counting up
    let prevY = H + 1;
    let prevK = 0;
    let edge = 0; // how much of row `top - 1` the ridge below already covers
    let edgeR = 0;
    let edgeG = 0;
    let edgeB = 0;
    for (let k = 0; k < rows; k++) {
      const z = depths[k]!;
      const h = field[k * columns + c]! * (1 - fc) + field[k * columns + c + 1]! * fc;
      const y = horizon - (focal * (h - CAMERA_Y)) / z;
      if (y < top) {
        const from = top - 1;
        const to = Math.max(0, Math.ceil(y - 0.5));
        for (let row = from; row >= to; row--) {
          const t = prevY > y && prevY < H + 1 ? clamp01((prevY - (row + 0.5)) / (prevY - y)) : 1;
          const kf = prevK + (k - prevK) * t;
          const ki = Math.min(rows - 2, kf | 0);
          const pz = depths[ki]! + (depths[ki + 1]! - depths[ki]!) * (kf - ki);
          const ph = CAMERA_Y + ((horizon - row - 0.5) * pz) / focal;
          shadePoint(cf, kf, u * pz, pz, ph);
          if (row === from && edge > 0) {
            colour[0] = colour[0] * (1 - edge) + edgeR * edge;
            colour[1] = colour[1] * (1 - edge) + edgeG * edge;
            colour[2] = colour[2] * (1 - edge) + edgeB * edge;
            edge = 0;
          }
          const at = row * W + px;
          put(at * 4, colour[0], colour[1], colour[2]);
          depthBuffer[at] = pz;
          top = row;
        }
        // The sliver of the next row this ridge reaches into: blended with whatever turns out to stand behind it.
        const sliver = top - y;
        if (sliver > 0 && sliver < 1) {
          shadePoint(cf, k, u * z, z, h);
          edge = sliver;
          edgeR = colour[0];
          edgeG = colour[1];
          edgeB = colour[2];
        }
        if (top <= 0) break;
      }
      prevY = y;
      prevK = k;
    }
    for (let row = top - 1; row >= 0; row--) {
      skyAt(light, sky, noise, u, (horizon - row) / Math.max(1, horizon), skyColour, px, row);
      if (row === top - 1 && edge > 0) {
        skyColour[0] = skyColour[0] * (1 - edge) + edgeR * edge;
        skyColour[1] = skyColour[1] * (1 - edge) + edgeG * edge;
        skyColour[2] = skyColour[2] * (1 - edge) + edgeB * edge;
      }
      put((row * W + px) * 4, skyColour[0], skyColour[1], skyColour[2]);
    }
  }

  const project = (x: number, z: number, lift = 0): ScenePoint => {
    const h = ground(x, z) + lift;
    const px = W / 2 + (focal * x) / z;
    const py = horizon - (focal * (h - CAMERA_Y)) / z;
    const row = Math.round(py) - 1;
    const col = Math.round(px);
    const inside = col >= 0 && col < W && row >= 0 && row < H;
    return { x: px, y: py, scale: focal / z, visible: inside && depthBuffer[row * W + col]! > z - 0.09 };
  };

  plantTrees();

  const steps = Array.from({ length: 33 }, (_, i) => i / 32);
  const { lift } = terrain;
  const mainRun = terrain.runs[2]!;
  const summitPeak = terrain.peaks[0]!;
  return {
    pixels,
    width: W,
    height: H,
    summit: highestPoint(),
    lodge: project(terrain.lodge.x, terrain.lodge.z),
    lift: steps.map((t) => project(lift.x0 + (lift.x1 - lift.x0) * t, lift.z0 + (lift.z1 - lift.z0) * t)),
    run: steps.map((t) => {
      const z = mainRun.top + (mainRun.bottom - mainRun.top) * t;
      return project(mainRun.x(z), z);
    }),
    light: { sun: light.sun.map((v) => v * light.sunStrength) as RGB, ambient: light.ambient, haze: light.haze },
  };

  /** The ridge's true high point near the main peak, for the wind to blow snow off. */
  function highestPoint(): ScenePoint {
    let bestX = summitPeak.x;
    let bestZ = summitPeak.z;
    let best = -Infinity;
    for (let z = PEAK_Z - 0.6; z <= PEAK_Z + 0.6; z += 0.06) {
      for (let x = summitPeak.x - 0.5; x <= summitPeak.x + 0.5; x += 0.05) {
        const rise = (ground(x, z) - CAMERA_Y) / z;
        if (rise > best) {
          best = rise;
          bestX = x;
          bestZ = z;
        }
      }
    }
    return { ...project(bestX, bestZ), visible: true };
  }

  /** Conifers, back to front, each tested against the slope in front of it. */
  function plantTrees(): void {
    const random = rng(hashString(`${mountain.id}:trees`));
    const count = Math.min(9000, Math.round(W * 9));
    const trees: { x: number; z: number; h: number; size: number; tint: number }[] = [];
    for (let i = 0; i < count; i++) {
      const u = (random() * 2 - 1) * (W / 2 / focal) * 1.04;
      const z = 2.35 + Math.pow(random(), 0.8) * 4.6;
      const x = u * z;
      const sizeRoll = random();
      const tint = random();
      const h = ground(x, z);
      if (h > treeline + 0.14 || onRun(x, z) > 0.05) continue;
      const slope = Math.hypot(ground(x + 0.03, z) - h, ground(x, z + 0.03) - h) / 0.03;
      if (forestAt(x, z, h, slope) < 0.25 + tint * 0.5 || slope > 1.7) continue;
      // Stunted near the treeline, tall in the valley.
      const vigour = 0.45 + 0.55 * smooth(0.05, -0.4, h - treeline);
      trees.push({ x, z, h, size: (0.05 + sizeRoll * 0.05) * vigour, tint });
    }
    trees.sort((a, b) => b.z - a.z);
    for (const tree of trees) {
      const scale = focal / tree.z;
      const tall = tree.size * scale;
      const cx = W / 2 + tree.x * scale;
      const foot = horizon - (tree.h - CAMERA_Y) * scale;
      if (tall < 1.2) continue;
      const cf = (tree.x / tree.z + uMax) / du;
      const kf = rowLookup[(((tree.z - NEAR) / (FAR - NEAR)) * 1023) | 0]!;
      const lit = shade[(kf | 0) * columns + Math.max(0, Math.min(columns - 1, cf | 0))]! * light.sunStrength;
      const haze = hazeAt(tree.z, tree.h);
      const half = tall * 0.2;
      const y0 = Math.max(0, Math.floor(foot - tall));
      const y1 = Math.min(H - 1, Math.floor(foot));
      const tiers = tall > 14 ? 5 : tall > 7 ? 4 : 3;
      for (let row = y0; row <= y1; row++) {
        const t = clamp01((row + 0.5 - (foot - tall)) / tall);
        const tier = (t * tiers) % 1;
        const reach = half * t * (0.62 + 0.5 * tier) + 0.35;
        const x0 = Math.max(0, Math.floor(cx - reach));
        const x1 = Math.min(W - 1, Math.ceil(cx + reach));
        for (let col = x0; col <= x1; col++) {
          const at = row * W + col;
          if (depthBuffer[at]! < tree.z - 0.06) continue;
          const off = (col + 0.5 - cx) / Math.max(0.6, reach);
          const cover = clamp01((1 - Math.abs(off)) * reach + 0.3);
          if (cover <= 0) continue;
          // Lit on the sun's side, snow held on the top of each tier.
          const side = 0.22 + 0.78 * clamp01(0.5 + off * (lx > 0 ? 0.9 : -0.9));
          const held = sky.fresh * sky.coverage * smooth(0.5, 0.05, tier) * (0.12 + 0.6 * tree.tint) * (0.55 + 0.45 * Math.sign(off * lx));
          const ar = (0.026 + tree.tint * 0.026) * (1 - held) + 0.82 * held;
          const ag = (0.058 + tree.tint * 0.034) * (1 - held) + 0.86 * held;
          const ab = (0.05 + tree.tint * 0.016) * (1 - held) + 0.92 * held;
          const direct = lit * side * 0.85;
          const fill = 0.4 + 0.45 * (1 - t);
          let r = ar * (light.sun[0] * direct + light.ambient[0] * fill);
          let g = ag * (light.sun[1] * direct + light.ambient[1] * fill);
          let b = ab * (light.sun[2] * direct + light.ambient[2] * fill);
          r += (light.haze[0] - r) * haze;
          g += (light.haze[1] - g) * haze;
          b += (light.haze[2] - b) * haze;
          const p = at * 4;
          pixels[p] = pixels[p]! + (tonemap(r) - pixels[p]!) * cover;
          pixels[p + 1] = pixels[p + 1]! + (tonemap(g) - pixels[p + 1]!) * cover;
          pixels[p + 2] = pixels[p + 2]! + (tonemap(b) - pixels[p + 2]!) * cover;
        }
      }
    }
  }
}

/** Linear light to display, with a soft shoulder. */
export function tonemap(v: number): number {
  const x = v < 0 ? 0 : v;
  const mapped = (x * (1 + x * 0.1)) / (1 + x * 0.62);
  return 255 * Math.pow(mapped > 1 ? 1 : mapped, 1 / 2.2);
}
