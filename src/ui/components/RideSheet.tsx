import { RiderSettingsPanel } from '@/ui/components/RiderSettings';
import { Sheet } from '@/ui/components/Sheet';
import type { RiderSettings } from '@/ui/hooks/usePreferences';

export interface RideSheetProps {
  settings: RiderSettings;
  onSettingsChange: (patch: Partial<RiderSettings>) => void;
  onSettingsReset: () => void;
  /** Every way out does the same thing: the page ranks with what is set here. */
  onClose: () => void;
  /** Hand off to the range planner for people comparing many days. */
  onCompareRange: () => void;
}

/** Your ride, over the page: how you ride. Where you start is the location button's. */
export function RideSheet({ settings, onSettingsChange, onSettingsReset, onClose, onCompareRange }: RideSheetProps) {
  return (
    <Sheet title="Your ride" onClose={onClose}>
      <RiderSettingsPanel settings={settings} onChange={onSettingsChange} onReset={onSettingsReset} alwaysOpen />
      <button type="button" className="linkbutton ridesheet-range" onClick={onCompareRange}>
        Weighing several days? Compare a whole range →
      </button>
      <button type="button" className="ridesheet-cta" onClick={onClose}>
        Show me
      </button>
    </Sheet>
  );
}
