import { useEffect } from 'react';
import type { Origin } from '@/domain/mountain';
import { OriginPicker } from '@/ui/components/OriginPicker';
import { RiderSettingsPanel } from '@/ui/components/RiderSettings';
import type { RiderSettings } from '@/ui/hooks/usePreferences';

export interface RideSheetProps {
  origin: Origin | null;
  onOriginChange: (origin: Origin) => void;
  settings: RiderSettings;
  onSettingsChange: (patch: Partial<RiderSettings>) => void;
  onSettingsReset: () => void;
  /** Every way out does the same thing: the page ranks with what is set here. */
  onClose: () => void;
  /** Hand off to the range planner for people comparing many days. */
  onCompareRange: () => void;
}

/**
 * Your ride, over the page: where you start and how you ride, the only
 * things the ranking ever asks. Everything here is remembered (except a GPS
 * fix), so most visits never open it.
 */
export function RideSheet({ origin, onOriginChange, settings, onSettingsChange, onSettingsReset, onClose, onCompareRange }: RideSheetProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    // The page underneath keeps its place while the sheet scrolls.
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = before;
    };
  }, [onClose]);

  return (
    <div className="home-sheet-backdrop" onClick={onClose}>
      <div
        className="home-sheet ridesheet shell"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ridesheet-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="ridesheet-head">
          <h2 id="ridesheet-title" className="ridesheet-title">
            Your ride
          </h2>
          <button type="button" className="home-sheet-close" onClick={onClose} autoFocus>
            Close
          </button>
        </div>
        <OriginPicker origin={origin} onChange={onOriginChange} />
        <RiderSettingsPanel settings={settings} onChange={onSettingsChange} onReset={onSettingsReset} alwaysOpen />
        <button type="button" className="linkbutton ridesheet-range" onClick={onCompareRange}>
          Weighing several days? Compare a whole range →
        </button>
        <button type="button" className="ridesheet-cta" onClick={onClose}>
          {origin ? 'Show me' : 'Done'}
        </button>
      </div>
    </div>
  );
}
