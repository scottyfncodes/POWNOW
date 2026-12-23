import { along, CABLE_HEIGHT } from './foreground';
import type { SceneResult, SceneSky } from './types';

/**
 * Everything that moves over the finished picture, and only what the data says
 * is moving: snow when it is snowing, snow off the summit when the wind is up,
 * chairs while the lift is open, a groomer at night. Coordinates are the
 * picture's own device pixels.
 */
export interface SceneMotion {
  /** False when nothing in this scene moves, so no frame loop is started. */
  readonly alive: boolean;
  draw(ctx: CanvasRenderingContext2D, seconds: number, dt: number): void;
}

const CHAIR_GAP = 1 / 15;
const CHAIR_SPEED = 0.013;
const GROOMER_LAP_S = 80;

export function createMotion(scene: SceneResult, sky: SceneSky, liftsTurning: boolean, scale: number): SceneMotion {
  const { width: W, height: H, light } = scene;
  const slant = Math.min(1.5, sky.wind / 38);

  const snowing = sky.snowfall > 0;
  const flakes = Array.from({ length: snowing ? Math.round((W * H) / (scale * scale) / 3400 * (0.5 + Math.min(1.3, sky.snowfall * 1.4))) : 0 }, () => {
    const near = Math.pow(Math.random(), 1.8);
    return { x: Math.random() * W, y: Math.random() * H, near, size: (0.55 + near * 1.55) * scale, fall: (26 + near * 78) * scale, sway: Math.random() * 6.28 };
  });

  const blowing = sky.wind >= 25 && sky.coverage > 0.4 && sky.visibility > 0.35;
  const plume = Array.from({ length: blowing ? 70 : 0 }, () => ({ age: Math.random(), speed: 0.7 + Math.random() * 0.6, lift: Math.random(), size: Math.random() }));
  const plumeTone = [light.sun, light.ambient].reduce((sum, c) => sum + c[0] + c[1] + c[2], 0) / 6;
  const plumeAlpha = Math.min(0.2, 0.05 + plumeTone * 0.16);

  const grooming = sky.sunAltitude < -4 && sky.coverage >= 0.4 && scene.run.some((point) => point.visible);
  const chairs = scene.lift.some((point) => point.visible);
  let ride = 0;

  return {
    alive: snowing || blowing || grooming || (chairs && liftsTurning),
    draw(ctx, seconds, dt) {
      ctx.clearRect(0, 0, W, H);

      if (chairs) {
        if (liftsTurning) ride = (ride + dt * CHAIR_SPEED) % CHAIR_GAP;
        ctx.fillStyle = `rgb(${light.ambient.map((c) => Math.round(24 + c * 40)).join(', ')})`;
        for (let t = ride; t < 1; t += CHAIR_GAP) {
          for (const side of [-1, 1]) {
            const point = along(scene.lift, side < 0 ? t : 1 - t);
            if (!point) continue;
            const s = point.scale;
            const x = point.x + side * 0.02 * s;
            const y = point.y - CABLE_HEIGHT * s;
            ctx.fillRect(x - 0.5 * scale * 0.5, y, Math.max(0.7, scale * 0.45), 0.02 * s);
            ctx.fillRect(x - 0.012 * s, y + 0.018 * s, 0.024 * s, Math.max(1, 0.011 * s));
          }
        }
      }

      if (grooming) {
        const lap = (seconds % GROOMER_LAP_S) / GROOMER_LAP_S;
        const down = lap < 0.5;
        const at = down ? lap * 2 : 2 - lap * 2;
        const point = along(scene.run, 0.12 + at * 0.8);
        const ahead = along(scene.run, 0.12 + at * 0.8 + (down ? 0.05 : -0.05));
        if (point) {
          const s = point.scale;
          if (ahead) {
            // Light lying on the slope: wide and flat, brightest nearest the machine.
            const beam = ctx.createRadialGradient(ahead.x, ahead.y, 0, ahead.x, ahead.y, 0.06 * s);
            beam.addColorStop(0, 'rgba(255, 232, 186, 0.42)');
            beam.addColorStop(1, 'rgba(255, 236, 196, 0)');
            ctx.fillStyle = beam;
            ctx.fillRect(ahead.x - 0.08 * s, ahead.y - 0.08 * s, 0.16 * s, 0.16 * s);
          }
          ctx.fillStyle = '#0b0d12';
          ctx.fillRect(point.x - 0.014 * s, point.y - 0.017 * s, 0.028 * s, 0.017 * s);
          ctx.fillStyle = '#fff1cf';
          ctx.fillRect(point.x - 0.012 * s, point.y - 0.022 * s, 0.007 * s, 0.006 * s);
          ctx.fillRect(point.x + 0.005 * s, point.y - 0.022 * s, 0.007 * s, 0.006 * s);
        }
      }

      if (blowing) {
        const { summit } = scene;
        const reach = (34 + sky.wind * 1.5) * scale;
        ctx.fillStyle = '#eaf3ff';
        for (const puff of plume) {
          puff.age += dt * puff.speed * 0.32;
          if (puff.age >= 1) {
            puff.age = 0;
            puff.lift = Math.random();
          }
          const t = puff.age;
          const x = summit.x + t * reach + Math.sin(t * 9 + puff.lift * 6) * 1.6 * scale;
          const y = summit.y + (1.5 - puff.lift * 4) * scale - t * (1 - t) * reach * 0.16 + t * t * puff.lift * 11 * scale;
          ctx.globalAlpha = plumeAlpha * Math.min(1, t * 9) * (1 - t);
          ctx.beginPath();
          ctx.ellipse(x, y, (1.6 + t * 8 + puff.size * 3) * scale, (0.8 + t * 2.6 + puff.size) * scale, 0.06, 0, 6.29);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      if (snowing) {
        ctx.fillStyle = '#e8f1fb';
        for (const flake of flakes) {
          flake.y += flake.fall * dt;
          flake.x += (slant * flake.fall + Math.sin(seconds * 0.9 + flake.sway) * 9 * scale) * dt;
          if (flake.y > H) {
            flake.y = -6;
            flake.x = Math.random() * W * (1 + slant) - W * slant;
          }
          if (flake.x > W + 8) flake.x -= W + 16;
          ctx.globalAlpha = 0.28 + flake.near * 0.5;
          ctx.beginPath();
          ctx.arc(flake.x, flake.y, flake.size, 0, 6.29);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    },
  };
}
