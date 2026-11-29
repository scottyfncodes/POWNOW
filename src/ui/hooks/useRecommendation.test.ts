import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAsync } from './useRecommendation';

afterEach(() => vi.useRealTimers());

describe('useAsync keepForMs: a paid-for answer is not paid for again on a return trip', () => {
  const setup = (keepForMs: number) => {
    const run = vi.fn(async () => 'ranking');
    const view = renderHook(({ enabled, input }) => useAsync(run, [input], { enabled, keepForMs }), {
      initialProps: { enabled: true, input: 'denver' },
    });
    return { run, view };
  };

  it('shows the same answer again, without running, when the screen comes back with the same inputs', async () => {
    const { run, view } = setup(15 * 60 * 1000);
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    view.rerender({ enabled: false, input: 'denver' });
    // Another screen changed an input and changed it back meanwhile.
    view.rerender({ enabled: false, input: 'boulder' });
    view.rerender({ enabled: true, input: 'denver' });
    await waitFor(() => expect(view.result.current).toMatchObject({ status: 'ready', data: 'ranking' }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs again when the inputs changed, when the answer is older than the window, or on reload', async () => {
    const { run, view } = setup(60_000);
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    view.rerender({ enabled: true, input: 'boulder' });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.result.current.status).toBe('ready'));

    const later = Date.now() + 61_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    view.rerender({ enabled: false, input: 'boulder' });
    view.rerender({ enabled: true, input: 'boulder' });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(view.result.current.status).toBe('ready'));

    act(() => view.result.current.reload());
    await waitFor(() => expect(run).toHaveBeenCalledTimes(4));
    vi.restoreAllMocks();
  });

  it('keeps nothing by default: a return trip runs again', async () => {
    const { run, view } = setup(0);
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    view.rerender({ enabled: false, input: 'denver' });
    expect(view.result.current.status).toBe('idle');
    view.rerender({ enabled: true, input: 'denver' });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  });
});
