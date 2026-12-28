import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAsync } from './useRecommendation';

const setup = (run: () => Promise<string>) => renderHook(({ enabled }) => useAsync(run, [], { enabled }), { initialProps: { enabled: true } });

describe('useAsync refresh: the answer on screen is never taken away to ask again', () => {
  it('keeps the old answer until the new one arrives', async () => {
    let finish: (value: string) => void = () => undefined;
    const run = vi.fn<() => Promise<string>>().mockResolvedValueOnce('first').mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const view = setup(run);
    await waitFor(() => expect(view.result.current).toMatchObject({ status: 'ready', data: 'first' }));
    act(() => view.result.current.refresh());
    expect(run).toHaveBeenCalledTimes(2);
    expect(view.result.current).toMatchObject({ status: 'ready', data: 'first' });
    await act(async () => finish('second'));
    expect(view.result.current).toMatchObject({ status: 'ready', data: 'second' });
  });

  it('keeps the old answer when the new one fails; a reload says so', async () => {
    const run = vi.fn<() => Promise<string>>().mockResolvedValueOnce('first').mockRejectedValue(new Error('down'));
    const view = setup(run);
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    await act(async () => view.result.current.refresh());
    expect(view.result.current).toMatchObject({ status: 'ready', data: 'first' });
    await act(async () => view.result.current.reload());
    await waitFor(() => expect(view.result.current).toMatchObject({ status: 'error', message: 'down' }));
  });
});
