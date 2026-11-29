import type { ReactNode } from 'react';

export type Tab = 'today' | 'snow' | 'plan' | 'mountains';

export interface BottomNavProps {
  active: Tab;
  onSelect: (tab: Tab) => void;
}

/*
 * Four marks drawn for this app at one stroke weight, not a stock icon set:
 * a sun clearing the ridge (today), a six-arm flake (snow), a route between
 * two points (plan), and the double peak the map pins already use
 * (mountains). The label carries the meaning; the mark only helps the eye.
 */
const ICONS: Record<Tab, ReactNode> = {
  today: (
    <>
      <path d="M3 18h18" />
      <path d="M7.5 18a4.5 4.5 0 0 1 9 0" />
      <path d="M12 7.5v2M5.6 10.6l1.4 1.4M18.4 10.6 17 12" />
    </>
  ),
  snow: (
    <>
      <path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9" />
      <path d="M9.6 4.6 12 6.4l2.4-1.8M9.6 19.4 12 17.6l2.4 1.8" />
    </>
  ),
  plan: (
    <>
      <circle cx="6" cy="18" r="2" />
      <circle cx="18" cy="6" r="2" />
      <path d="M7.6 16.6C11 14 8 10 11.5 8.6 13.4 7.8 15 7.6 16.2 7" />
    </>
  ),
  mountains: (
    <>
      <path d="M2.5 19 9 8.5l3.2 5.1" />
      <path d="M8 19l7-11.5L21.5 19Z" />
      <path d="M12.9 11l2.1 1.4 1.9-1.4" />
    </>
  ),
};

const TABS: { tab: Tab; label: string }[] = [
  { tab: 'today', label: 'Today' },
  { tab: 'snow', label: 'Snow' },
  { tab: 'plan', label: 'Plan' },
  { tab: 'mountains', label: 'Mountains' },
];

/** The app's four destinations, always one tap away. */
export function BottomNav({ active, onSelect }: BottomNavProps) {
  return (
    <nav className="bottomnav" aria-label="Main">
      <ul className="bottomnav-list">
        {TABS.map(({ tab, label }) => (
          <li key={tab}>
            <button
              type="button"
              className={`bottomnav-tab${active === tab ? ' is-active' : ''}`}
              aria-current={active === tab ? 'page' : undefined}
              onClick={() => onSelect(tab)}
            >
              <svg
                className="bottomnav-icon"
                viewBox="0 0 24 24"
                width="24"
                height="24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {ICONS[tab]}
              </svg>
              <span className="bottomnav-label">{label}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
