import type { Origin } from '@/domain/mountain';
import { ScreenHeader } from '@/ui/components/ScreenHeader';
import { StartAsk } from '@/ui/components/StartAsk';

export interface StartScreenProps {
  title: string;
  why: string;
  onChange: (origin: Origin) => void;
  onBack: () => void;
}

/** A screen that is all about the drive, opened (from a link, say) before anyone has said where it starts. */
export function StartScreen({ title, why, onChange, onBack }: StartScreenProps) {
  return (
    <div className="screen">
      <ScreenHeader onBack={onBack} title={title} />
      <div role="main" className="screen-body shell startscreen">
        <StartAsk why={why} onChange={onChange} />
      </div>
    </div>
  );
}
