import { type RefObject, useEffect, useRef, useState } from 'react';
import type { Mountain } from '@/domain/mountain';
import { canRenderScenes, requestScene } from '@/scene/client';
import { type SceneMoment, sceneMountain } from '@/scene/conditions';
import { drawBuilt, drawForeground } from '@/scene/foreground';
import { createMotion, type SceneMotion } from '@/scene/motion';
import type { SceneRequest, SceneResult } from '@/scene/types';
import { useReducedMotion } from '@/ui/hooks/useReducedMotion';

export interface MountainSceneProps {
  mountain: Mountain;
  moment: SceneMoment;
  /**
   * The gap in the layout the mountain should stand in: summit at its top,
   * base area at its foot. Without one the picture frames itself.
   */
  windowRef?: RefObject<HTMLElement | null>;
  /** The page colour the foreground trees fade into. */
  ground?: string;
  className?: string;
}

const FRAME_MS = 1000 / 30;

interface Size {
  width: number;
  height: number;
  peak: number;
  base: number;
}

const measure = (root: HTMLElement, gap: HTMLElement | null | undefined): Size | null => {
  const box = root.getBoundingClientRect();
  if (box.width < 40) return null;
  if (!gap) return { width: box.width, height: box.height, peak: box.height * 0.2, base: box.height * 0.86 };
  const hole = gap.getBoundingClientRect();
  const peak = hole.top - box.top;
  const base = hole.bottom - box.top;
  // The picture ends a little below the gap, where its foreground has faded into the page.
  const height = Math.round(base + (base - peak) * 0.24);
  root.style.height = `${height}px`;
  return { width: box.width, height, peak, base };
};

/**
 * The mountain, in the light and weather its forecast gives this minute.
 *
 * A picture, not a map: its shape is drawn from the mountain's own vertical,
 * acreage and treeline, so it is always the same mountain, but it is no
 * survey of the real one. It says nothing the words beside it don't, so it is
 * hidden from assistive technology.
 *
 * The terrain is rendered once in a worker and kept. What moves is a second,
 * light canvas at 30 frames a second, stopped off screen, in a hidden tab and
 * for reduced motion.
 */
export function MountainScene({ mountain, moment, windowRef, ground = '#04060a', className }: MountainSceneProps) {
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const pictureRef = useRef<HTMLSpanElement | null>(null);
  const motionRef = useRef<HTMLCanvasElement | null>(null);
  /** What is on the canvas now, so scrolling a card away and back doesn't paint it again. */
  const paintedRef = useRef('');
  const reduced = useReducedMotion();
  const [size, setSize] = useState<Size | null>(null);
  const [near, setNear] = useState(false);
  const [drawn, setDrawn] = useState<{ request: SceneRequest; scene: SceneResult; scale: number } | null>(null);

  // Off-screen cards wait their turn.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !canRenderScenes()) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => setNear(entries.some((entry) => entry.isIntersecting)), { rootMargin: '300px 0px' });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !canRenderScenes() || typeof ResizeObserver === 'undefined') return;
    let timer = 0;
    const update = () => {
      const next = measure(root, windowRef?.current);
      setSize((previous) =>
        next && previous && (Object.keys(next) as (keyof Size)[]).every((key) => Math.abs(next[key] - previous[key]) < 2) ? previous : next,
      );
    };
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, 60);
    });
    observer.observe(root);
    const gap = windowRef?.current;
    if (gap) {
      observer.observe(gap);
      // The words above it can move the gap without resizing it.
      if (gap.parentElement) observer.observe(gap.parentElement);
    }
    update();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [windowRef, mountain.id]);

  const { sky, liftsTurning } = moment;
  const skyKey = JSON.stringify(sky);
  useEffect(() => {
    if (!near || !size) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2, 1700 / size.width);
    const px = (value: number) => Math.round(value * scale);
    const request: SceneRequest = {
      mountain: sceneMountain(mountain),
      sky,
      frame: { width: px(size.width), height: px(size.height), peakY: px(size.peak), baseY: px(size.base) },
    };
    const key = JSON.stringify([request, ground]);
    if (paintedRef.current === key) return;
    let current = true;
    requestScene(request).then(
      (scene) => {
        const host = pictureRef.current;
        if (!current || !host) return;
        const canvas = document.createElement('canvas');
        canvas.width = scene.width;
        canvas.height = scene.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.putImageData(new ImageData(scene.pixels, scene.width, scene.height), 0, 0);
        drawBuilt(ctx, request, scene);
        drawForeground(ctx, request, scene, ground);
        // The new light comes up over the old picture; the old one goes once it is covered.
        const before = [...host.children];
        canvas.className = 'scene-picture';
        host.append(canvas);
        paintedRef.current = key;
        window.setTimeout(() => before.forEach((old) => old.remove()), 900);
        setDrawn({ request, scene, scale });
      },
      () => {
        // The plain sky behind stays. Nothing on the page depends on the picture.
      },
    );
    return () => {
      current = false;
    };
    // `sky` is compared by value through skyKey; the mountain by id.
  }, [near, size, skyKey, mountain.id, ground]);

  useEffect(() => {
    const canvas = motionRef.current;
    if (!canvas || !drawn || !near) return;
    canvas.width = drawn.scene.width;
    canvas.height = drawn.scene.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const motion: SceneMotion = createMotion(drawn.scene, drawn.request.sky, liftsTurning, drawn.scale);
    if (reduced || !motion.alive) {
      // Still: parked chairs, and no weather frozen in mid-air.
      createMotion(drawn.scene, { ...drawn.request.sky, snowfall: 0, wind: 0 }, false, drawn.scale).draw(ctx, 20, 0);
      return;
    }
    let frame = 0;
    let last = 0;
    const tick = (time: number) => {
      frame = requestAnimationFrame(tick);
      if (time - last < FRAME_MS - 2) return;
      const dt = last === 0 ? 0 : Math.min(0.1, (time - last) / 1000);
      last = time;
      motion.draw(ctx, time / 1000, dt);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      // Off screen it holds no memory: a long list has a canvas per card.
      canvas.width = 0;
    };
  }, [drawn, near, reduced, liftsTurning]);

  return (
    <span ref={rootRef} className={`scene${className ? ` ${className}` : ''}`} aria-hidden="true">
      <span ref={pictureRef} className="scene-pictures" />
      <canvas ref={motionRef} className="scene-motion" />
    </span>
  );
}
