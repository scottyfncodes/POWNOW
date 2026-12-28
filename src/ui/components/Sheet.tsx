import { type ReactNode, useEffect } from 'react';

/** A titled sheet over the page. Escape, the backdrop and Close are all the same way out. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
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
      <div className="home-sheet ridesheet shell" role="dialog" aria-modal="true" aria-labelledby="ridesheet-title" onClick={(event) => event.stopPropagation()}>
        <div className="ridesheet-head">
          <h2 id="ridesheet-title" className="ridesheet-title">
            {title}
          </h2>
          <button type="button" className="home-sheet-close" onClick={onClose} autoFocus>
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
