import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@/ui/hooks/usePreferences';
import { RiderSettingsPanel } from './RiderSettings';

describe('the passes a rider holds', () => {
  it('swaps one Ikon version for another and keeps the Epic Pass', async () => {
    const onChange = vi.fn();
    render(<RiderSettingsPanel settings={{ ...DEFAULT_SETTINGS, passes: ['epic', 'ikon'] }} onChange={onChange} onReset={() => {}} alwaysOpen />);
    await userEvent.click(screen.getByRole('button', { name: 'Ikon Base Pass' }));
    expect(onChange).toHaveBeenCalledWith({ passes: ['epic', 'ikon-base'] });
  });

  it('lets Indy and Mountain Collective sit side by side', async () => {
    const onChange = vi.fn();
    render(<RiderSettingsPanel settings={{ ...DEFAULT_SETTINGS, passes: ['indy'] }} onChange={onChange} onReset={() => {}} alwaysOpen />);
    await userEvent.click(screen.getByRole('button', { name: 'Mountain Collective' }));
    expect(onChange).toHaveBeenCalledWith({ passes: ['indy', 'mountain-collective'] });
  });
});
