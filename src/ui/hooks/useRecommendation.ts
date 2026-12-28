import { useCallback, useEffect, useRef, useState } from 'react';

export type AsyncState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string };

export type AsyncResult<T> = AsyncState<T> & {
  /** Ask again from scratch, through the loading state. */
  reload: () => void;
  /** Ask again behind the answer on screen: it stays until a new one arrives, and stays if none does. */
  refresh: () => void;
};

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
  } = {},
): AsyncResult<T> {
  const { enabled = true } = options;
  const minimumMs = (options.minimumMs ?? 0) * FLOOR_SCALE;
  const [state, setState] = useState<AsyncState<T>>({ status: 'idle' });
  const [nonce, setNonce] = useState(0);
  const runRef = useRef(run);
  runRef.current = run;
  // Read when a run starts, not a dependency: a screen change that only
  // alters the floor must not throw away an answer already computed.
  const minimumRef = useRef(minimumMs);
  minimumRef.current = minimumMs;
  const quietRef = useRef(false);

  useEffect(() => {
    const quiet = quietRef.current;
    quietRef.current = false;
    if (!enabled) {
      setState({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setState((current) => (quiet && current.status === 'ready' ? current : { status: 'loading' }));
    const startedAt = Date.now();

    runRef
      .current()
      .then(async (data) => {
        const elapsed = Date.now() - startedAt;
        const floor = minimumRef.current;
        if (elapsed < floor) {
          await new Promise((resolve) => setTimeout(resolve, floor - elapsed));
        }
        if (cancelled) return;
        setState({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const failed = { status: 'error' as const, message: error instanceof Error ? error.message : 'Something went sideways.' };
        setState((current) => (quiet && current.status === 'ready' ? current : failed));
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, nonce]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);
  const refresh = useCallback(() => {
    quietRef.current = true;
    setNonce((value) => value + 1);
  }, []);
  return { ...state, reload, refresh };
}
