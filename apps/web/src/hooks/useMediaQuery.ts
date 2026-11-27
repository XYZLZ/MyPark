'use client';

import { useSyncExternalStore } from 'react';

/**
 * Whether a media query matches. The server snapshot and a missing `matchMedia`
 * (jsdom) both return `serverValue`, which defaults to the wide layout.
 */
export function useMediaQuery(query: string, serverValue = true): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window.matchMedia !== 'function') return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : serverValue),
    () => serverValue,
  );
}
