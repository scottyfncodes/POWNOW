import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { INTRO_FADE_MS, INTRO_FIRST_HOLD_MS, INTRO_SEEN_STORAGE_KEY, IntroSplash } from './IntroSplash';

describe('IntroSplash', () => {
  afterEach(() => vi.useRealTimers());

  it('holds the name and its promise on the very first open, then fades away and remembers it was seen', () => {
    window.localStorage.removeItem(INTRO_SEEN_STORAGE_KEY);
    vi.useFakeTimers();
    const { container } = render(<IntroSplash />);
    expect(screen.getByText('Find your best mountain day.')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(INTRO_FIRST_HOLD_MS - 1));
    expect(container.querySelector('.intro')).not.toHaveClass('is-leaving');
    act(() => vi.advanceTimersByTime(1));
    expect(container.querySelector('.intro')).toHaveClass('is-leaving');
    act(() => vi.advanceTimersByTime(INTRO_FADE_MS));
    expect(container.querySelector('.intro')).toBeNull();
    expect(window.localStorage.getItem(INTRO_SEEN_STORAGE_KEY)).toBe('1');
  });

  it('never stands between a returning rider and today\'s call', () => {
    window.localStorage.setItem(INTRO_SEEN_STORAGE_KEY, '1');
    const { container } = render(<IntroSplash />);
    expect(container.querySelector('.intro')).toBeNull();
  });

  it('a tap skips the hold', () => {
    window.localStorage.removeItem(INTRO_SEEN_STORAGE_KEY);
    vi.useFakeTimers();
    const { container } = render(<IntroSplash />);
    fireEvent.click(container.querySelector('.intro')!);
    expect(container.querySelector('.intro')).toHaveClass('is-leaving');
    act(() => vi.advanceTimersByTime(INTRO_FADE_MS));
    expect(container.querySelector('.intro')).toBeNull();
  });
});
