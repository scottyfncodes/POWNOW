import { createContext, useContext } from 'react';

/**
 * What tapping the POW NOW logo does: back to the one page everything starts from.
 * `null` outside the app (a screen rendered alone in a test), where the logo
 * is just a logo.
 */
export const HomeContext = createContext<(() => void) | null>(null);

export const useHome = () => useContext(HomeContext);
