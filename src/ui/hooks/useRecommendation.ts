import { useCallback, useEffect, useRef, useState } from 'react';

export type AsyncState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string };

/**
 * A tiny async runner with an artificial floor on how fast it can finish.
 *
 * The floor is not a fake progress bar: the loading sequence is where POW NOW
 * tells you what it is doing on your behalf ("checking the roads…"), and a
 * result that flashes past in 40ms reads as if nothing was checked at all.
 */
/**
 * Tests should exercise the loading state, not sit through it.
 */
const FLOOR_SCALE = import.meta.env.MODE === 'test' ? 0.08 : 1;

export function useAsync<T>(
  run: () => Promise<T>,
  deps: unknown[],
  options: {
    enabled?: boolean;
    minimumMs?: number;
    /**
     * Keep a finished answer through a stretch of being disabled, and show it
     * again on return without re-running, while the inputs are unchanged and
     * the answer is younger than this. For a run that spends something real
     * per call (the ranking's live traffic): leaving a screen and coming back
     * must not pay for the same answer twice.
     */
    keepForMs?: number;
  } = {},
): AsyncState<T> & { reload: () => void } {
  const { enabled = true, keepForMs = 0 } = options;
  const minimumMs = (options.minimumMs ?? 0) * FLOOR_SCALE;
  const [state, setState] = useState<AsyncState<T>>({ status: 'idle' });
  const [nonce, setNonce] = useState(0);
  const runRef = useRef(run);
  runRef.current = run;
  // Read when a run starts, not a dependency: a screen change that only
  // alters the floor must not throw away an answer already computed.
  const minimumRef = useRef(minimumMs);
  minimumRef.current = minimumMs;
  // The inputs and finish time of the answer on screen, when it may be kept.
  const keptRef = useRef<{ deps: unknown[]; at: number; data: T } | null>(null);
  const runDeps = [...deps, nonce];

  useEffect(() => {
    const kept = keptRef.current;
    const reusable =
      kept !== null &&
      Date.now() - kept.at < keepForMs &&
      kept.deps.length === runDeps.length &&
      kept.deps.every((value, i) => Object.is(value, runDeps[i]));
    if (!enabled) {
      setState({ status: 'idle' });
      return;
    }
    if (!reusable) keptRef.current = null;
    let cancelled = false;
    setState({ status: 'loading' });
    const startedAt = Date.now();

    // A kept answer still takes the screen's floor: the loading sequence is part of the screen.
    (reusable ? Promise.resolve(kept.data) : runRef.current())
      .then(async (data) => {
        const elapsed = Date.now() - startedAt;
        const floor = minimumRef.current;
        if (elapsed < floor) {
          await new Promise((resolve) => setTimeout(resolve, floor - elapsed));
        }
        if (cancelled) return;
        if (keepForMs > 0 && !reusable) keptRef.current = { deps: runDeps, at: Date.now(), data };
        setState({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Something went sideways.',
        });
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, nonce]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { ...state, reload };
}
