import type { Origin } from '@/domain/mountain';
import { OriginPicker } from './OriginPicker';

/**
 * The one question the app has to ask, in place of the answer that depends on
 * it, and only there: the snow, the map and every mountain's facts work without it.
 */
export function StartAsk({ why, onChange, title = 'Where are you starting from?', byAddress = false }: { why: string; onChange: (origin: Origin) => void; title?: string; byAddress?: boolean }) {
  return (
    <section className="startask" aria-labelledby="startask-title">
      <h2 id="startask-title" className="startask-title">
        {title}
      </h2>
      <p className="startask-why">{why}</p>
      <OriginPicker onChange={onChange} byAddress={byAddress} />
    </section>
  );
}
