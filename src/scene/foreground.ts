import { hashString, rng } from './noise';
import { tonemap } from './render';
import type { RGB, SceneRequest, SceneResult, ScenePoint } from './types';

const css = (r: number, g: number, b: number, a = 1): string => `rgba(${Math.round(tonemap(r))}, ${Math.round(tonemap(g))}, ${Math.round(tonemap(b))}, ${a})`;
const lit = (albedo: RGB, light: SceneResult['light'], sun: number, sky: number): string =>
  css(albedo[0] * (light.sun[0] * sun + light.ambient[0] * sky), albedo[1] * (light.sun[1] * sun + light.ambient[1] * sky), albedo[2] * (light.sun[2] * sun + light.ambient[2] * sky));

/** World height of a lift tower and of the cable that hangs from it. */
export const CABLE_HEIGHT = 0.075;

export const windowsLit = (sunAltitude: number, cloud: number): boolean => sunAltitude < 5 || (cloud > 0.75 && sunAltitude < 14);

/** What people built: the lift and the lodge, drawn over the finished terrain. */
export function drawBuilt(ctx: CanvasRenderingContext2D, request: SceneRequest, scene: SceneResult): void {
  const { light, lift } = scene;
  ctx.save();
  ctx.lineCap = 'round';
  const steel = lit([0.1, 0.11, 0.13], light, 0.5, 0.8);

  for (const side of [-1, 1]) {
    ctx.beginPath();
    let open = false;
    for (const point of lift) {
      const x = point.x + side * 0.02 * point.scale;
      const y = point.y - CABLE_HEIGHT * point.scale;
      if (!point.visible) {
        open = false;
        continue;
      }
      if (open) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      open = true;
    }
    ctx.strokeStyle = steel;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = Math.max(0.5, scene.width / 1300);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  lift.forEach((point, index) => {
    if (index % 5 !== 1 || !point.visible) return;
    const s = point.scale;
    const top = point.y - CABLE_HEIGHT * s;
    ctx.strokeStyle = steel;
    ctx.lineWidth = Math.max(0.7, 0.0042 * s);
    ctx.beginPath();
    ctx.moveTo(point.x, point.y);
    ctx.lineTo(point.x, top);
    ctx.moveTo(point.x - 0.021 * s, top);
    ctx.lineTo(point.x + 0.021 * s, top);
    ctx.stroke();
  });

  drawLodge(ctx, request, scene);
  ctx.restore();
}

function drawLodge(ctx: CanvasRenderingContext2D, { sky }: SceneRequest, { lodge, light }: SceneResult): void {
  const s = lodge.scale;
  if (s < 40) return;
  const timber = lit([0.13, 0.08, 0.055], light, 0.55, 0.75);
  const timberShade = lit([0.09, 0.055, 0.045], light, 0.1, 0.6);
  const roofSnow = lit([0.9, 0.93, 0.98], light, 0.75, 0.8);
  const roofBare = lit([0.1, 0.09, 0.1], light, 0.6, 0.8);
  const roof = sky.coverage > 0.15 ? roofSnow : roofBare;
  const glowing = windowsLit(sky.sunAltitude, sky.cloud);
  const pane = glowing ? '#ffd08a' : lit([0.08, 0.1, 0.14], light, 0.3, 1.2);

  const gable = (x: number, y: number, w: number, wall: number, rise: number, depth: number): void => {
    // The long side falls away to the right, the gable faces us.
    ctx.fillStyle = timberShade;
    ctx.fillRect(x + w / 2, y - wall, depth, wall);
    ctx.fillStyle = timber;
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y);
    ctx.lineTo(x - w / 2, y - wall);
    ctx.lineTo(x, y - wall - rise);
    ctx.lineTo(x + w / 2, y - wall);
    ctx.lineTo(x + w / 2, y);
    ctx.fill();
    ctx.fillStyle = roof;
    ctx.beginPath();
    const eave = w * 0.1;
    ctx.moveTo(x, y - wall - rise - eave * 0.9);
    ctx.lineTo(x + depth, y - wall - rise - eave * 0.9);
    ctx.lineTo(x + w / 2 + depth + eave, y - wall + eave * 0.7);
    ctx.lineTo(x + w / 2 + eave, y - wall + eave * 0.7);
    ctx.fill();
    ctx.strokeStyle = roof;
    ctx.lineWidth = Math.max(1, w * 0.09);
    ctx.beginPath();
    ctx.moveTo(x - w / 2 - eave, y - wall + eave * 0.7);
    ctx.lineTo(x, y - wall - rise - eave * 0.4);
    ctx.lineTo(x + w / 2 + eave, y - wall + eave * 0.7);
    ctx.stroke();
    ctx.fillStyle = pane;
    const ww = w * 0.13;
    for (const at of [-0.27, 0, 0.27]) ctx.fillRect(x + at * w - ww / 2, y - wall * 0.72, ww, wall * 0.46);
    ctx.fillRect(x - ww / 2, y - wall - rise * 0.42, ww, rise * 0.28);
    for (let i = 1; i < 4; i++) ctx.fillRect(x + w / 2 + (depth * i) / 4 - ww / 2, y - wall * 0.7, ww, wall * 0.4);
  };

  const y = lodge.y + 0.01 * s;
  if (glowing) {
    // Lamplight on the snow in front of the doors, no further.
    const pool = ctx.createRadialGradient(lodge.x, y, 0, lodge.x, y, 0.2 * s);
    pool.addColorStop(0, 'rgba(255, 184, 104, 0.4)');
    pool.addColorStop(1, 'rgba(255, 184, 104, 0)');
    ctx.save();
    ctx.translate(0, y * 0.72);
    ctx.scale(1, 0.28);
    ctx.fillStyle = pool;
    ctx.fillRect(lodge.x - 0.2 * s, y - 0.2 * s, 0.4 * s, 0.4 * s);
    ctx.restore();
  }
  gable(lodge.x + 0.095 * s, y - 0.012 * s, 0.062 * s, 0.03 * s, 0.028 * s, 0.05 * s);
  gable(lodge.x - 0.02 * s, y, 0.09 * s, 0.042 * s, 0.045 * s, 0.075 * s);
}

/**
 * The trees the viewer stands among. Nearly black at the foot, so the picture
 * ends in the same dark the page is made of instead of at an edge.
 */
export function drawForeground(ctx: CanvasRenderingContext2D, request: SceneRequest, scene: SceneResult, ground: string): void {
  const { width: W, height: H, peakY, baseY } = request.frame;
  const band = baseY - peakY;
  const random = rng(hashString(`${request.mountain.id}:near`));
  const { light } = scene;
  const needles = css(0.004 + light.ambient[0] * 0.016, 0.006 + light.ambient[1] * 0.022, 0.009 + light.ambient[2] * 0.024);
  const snow = css(light.ambient[0] * 0.34 + light.sun[0] * 0.05, light.ambient[1] * 0.36 + light.sun[1] * 0.05, light.ambient[2] * 0.4 + light.sun[2] * 0.05);
  const held = request.sky.coverage > 0.5 ? 0.25 + 0.6 * request.sky.fresh : 0;

  const low = ctx.createLinearGradient(0, baseY - band * 0.05, 0, H);
  low.addColorStop(0, 'rgba(4, 6, 10, 0)');
  low.addColorStop(0.75, ground);
  ctx.fillStyle = low;
  ctx.fillRect(0, baseY - band * 0.05, W, H);

  const count = Math.max(9, Math.round((W / band) * 8));
  const trees = Array.from({ length: count }, (_, i) => {
    const x = ((i + 0.5 + (random() - 0.5) * 1.1) / count) * W;
    // Tall at the sides of the frame, low in the middle: the mountain is the subject.
    const edge = Math.min(1, Math.abs(x - W / 2) / Math.min(W / 2, band * 1.5));
    const tall = band * (0.13 + 0.12 * random() + 0.62 * Math.pow(edge, 3.2) * (0.55 + 0.6 * random()));
    return { x, tall, foot: baseY + band * (0.12 + random() * 0.05), seed: random() };
  }).sort((a, b) => a.tall - b.tall);

  for (const tree of trees) conifer(ctx, tree, needles, snow, held, light.sun[0] > 0.4 ? Math.sign(Math.sin((request.sky.sunAzimuth * Math.PI) / 180)) || 1 : -1);

  const fade = ctx.createLinearGradient(0, baseY - band * 0.02, 0, Math.min(H, baseY + band * 0.16));
  fade.addColorStop(0, 'rgba(4, 6, 10, 0)');
  fade.addColorStop(1, ground);
  ctx.fillStyle = fade;
  ctx.fillRect(0, baseY - band * 0.02, W, H);
}

function conifer(ctx: CanvasRenderingContext2D, tree: { x: number; tall: number; foot: number; seed: number }, needles: string, snow: string, held: number, side: number): void {
  const random = rng(Math.floor(tree.seed * 1e9));
  const { x, tall, foot } = tree;
  const top = foot - tall;
  const half = tall * (0.15 + random() * 0.05);
  const whorls = Math.max(6, Math.min(24, Math.round(tall / 7)));
  ctx.fillStyle = needles;
  ctx.fillRect(x - tall * 0.008, top, Math.max(1, tall * 0.016), tall);
  const caps: [number, number, number, number][] = [];
  ctx.beginPath();
  for (let i = 0; i < whorls; i++) {
    const t = (i + 0.6) / whorls;
    const y = top + tall * 0.94 * t;
    const thick = (tall / whorls) * 1.35;
    for (const dir of [-1, 1]) {
      const reach = half * Math.pow(t, 0.82) * (0.72 + random() * 0.5);
      const droop = reach * (0.24 + random() * 0.2);
      const tipX = x + dir * reach;
      const tipY = y + droop;
      ctx.moveTo(x, y - thick * 0.5);
      ctx.quadraticCurveTo(x + dir * reach * 0.55, y - thick * 0.12, tipX, tipY);
      // Ragged underside: hanging twigs, not a clean triangle.
      ctx.lineTo(x + dir * reach * 0.74, y + droop * 0.72 + thick * 0.2);
      ctx.lineTo(x + dir * reach * 0.6, y + droop * 0.95 + thick * 0.26);
      ctx.lineTo(x + dir * reach * 0.36, y + thick * 0.52);
      ctx.lineTo(x, y + thick * 0.75);
      if (random() < held * (dir === side ? 1 : 0.62)) caps.push([x + dir * reach * 0.24, y - thick * 0.2 + droop * 0.08, tipX, tipY]);
    }
  }
  ctx.fill();
  if (caps.length > 0) {
    ctx.strokeStyle = snow;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.62;
    ctx.lineWidth = Math.max(0.8, tall / 95);
    ctx.beginPath();
    for (const [x0, y0, x1, y1] of caps) {
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo((x0 + x1) / 2, y0 + (y1 - y0) * 0.22, x1, y1);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

/** The point a share of the way along a projected line; null where the terrain hides it. */
export function along(points: readonly ScenePoint[], t: number): ScenePoint | null {
  const at = Math.max(0, Math.min(1, t)) * (points.length - 1);
  const i = Math.min(points.length - 2, Math.floor(at));
  const a = points[i];
  const b = points[i + 1];
  if (!a || !b || !a.visible || !b.visible) return null;
  const f = at - i;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, scale: a.scale + (b.scale - a.scale) * f, visible: true };
}
