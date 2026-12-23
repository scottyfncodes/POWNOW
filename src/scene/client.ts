import type { SceneRequest, SceneResult } from './types';

/** Finished pictures kept for the way back: a phone hero is about 3 MB, a card a fifth of that. */
const KEEP_BYTES = 24 * 1024 * 1024;

const cache = new Map<string, Promise<SceneResult>>();
const sizes = new Map<string, number>();
const waiting = new Map<number, { resolve: (result: SceneResult) => void; reject: (error: Error) => void }>();
let worker: Worker | null = null;
let nextId = 0;

/** Pictures need a worker: without one (tests, a very old browser) the app shows its plain sky and works the same. */
export const canRenderScenes = (): boolean => typeof Worker !== 'undefined';

function getWorker(): Worker {
  if (worker) return worker;
  const created = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  created.onmessage = ({ data }: MessageEvent<{ id: number; result: SceneResult }>) => {
    waiting.get(data.id)?.resolve(data.result);
    waiting.delete(data.id);
  };
  created.onerror = () => {
    for (const { reject } of waiting.values()) reject(new Error('Scene worker failed.'));
    waiting.clear();
    worker = null;
  };
  worker = created;
  return created;
}

export function requestScene(request: SceneRequest): Promise<SceneResult> {
  const key = JSON.stringify(request);
  const known = cache.get(key);
  if (known) {
    // Most recently used goes last.
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const id = nextId++;
  const promise = new Promise<SceneResult>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ id, request });
  });
  cache.set(key, promise);
  sizes.set(key, request.frame.width * request.frame.height * 4);
  promise.catch(() => cache.delete(key));
  let total = 0;
  for (const kept of cache.keys()) total += sizes.get(kept) ?? 0;
  for (const oldest of cache.keys()) {
    if (total <= KEEP_BYTES || oldest === key) break;
    total -= sizes.get(oldest) ?? 0;
    cache.delete(oldest);
    sizes.delete(oldest);
  }
  return promise;
}
