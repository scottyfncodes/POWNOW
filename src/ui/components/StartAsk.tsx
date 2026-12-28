import type { Origin } from '@/domain/mountain';
import { OriginPicker } from './OriginPicker';

/**
 * The one question the app has to ask, in place of the answer that depends on
 * it, and only there: the snow, the map and every profile work without it.
 */
export function StartAsk({ why, onChange }: { why: string; onChange: (origin: Origin) => void }) {
  return (
    <section className="startask" aria-labelledby="startask-title">
      <h2 id="startask-title" className="startask-title">
        Where are you starting from?
      </h2>
      <p className="startask-why">{why}</p>
      <OriginPicker origin={null} onChange={onChange} />
    </section>
  );
}
