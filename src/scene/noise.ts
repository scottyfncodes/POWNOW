/** A small seeded gradient-free value noise with derivatives: enough for terrain, with no table shared between seeds. */

const N = 256;

export interface Noise {
  /** -1..1, writing d/dx and d/dy to `out`. */
  sample(x: number, y: number, out: { dx: number; dy: number }): number;
  /** -1..1 */
  at(x: number, y: number): number;
}

export function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createNoise(seed: number): Noise {
  const random = rng(seed);
  const values = new Float32Array(N * N);
  for (let i = 0; i < values.length; i++) values[i] = random() * 2 - 1;

  const sample = (x: number, y: number, out: { dx: number; dy: number } | null): number => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const x0 = xi & 255;
    const x1 = (xi + 1) & 255;
    const y0 = (yi & 255) << 8;
    const y1 = ((yi + 1) & 255) << 8;
    const a = values[y0 | x0]!;
    const b = values[y0 | x1]!;
    const c = values[y1 | x0]!;
    const d = values[y1 | x1]!;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const k = a - b - c + d;
    if (out) {
      out.dx = 30 * fx * fx * (fx * (fx - 2) + 1) * (b - a + k * v);
      out.dy = 30 * fy * fy * (fy * (fy - 2) + 1) * (c - a + k * u);
    }
    return a + (b - a) * u + (c - a) * v + k * u * v;
  };

  return { sample, at: (x, y) => sample(x, y, null) };
}
