import type { Origin } from '@/domain/mountain';
import { OriginPicker } from '@/ui/components/OriginPicker';
import { Sheet } from '@/ui/components/Sheet';

/** Your location, over the page: saying where you start is all it takes, so choosing closes it. */
export function LocationSheet({ origin, onChange, onClose }: { origin: Origin | null; onChange: (origin: Origin) => void; onClose: () => void }) {
  return (
    <Sheet title="Your location" onClose={onClose}>
      <p className="locationsheet-now">
        {origin ? (
          <>
            Starting from <strong>{origin.id === 'gps' ? 'your current location' : origin.name}</strong>
          </>
        ) : (
          'Every drive, and which mountains are in reach, is measured from here.'
        )}
      </p>
      <OriginPicker onChange={onChange} />
    </Sheet>
  );
}
