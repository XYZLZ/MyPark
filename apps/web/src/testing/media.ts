import { vi } from 'vitest';

const REM_PX = 16;

/** Stubs `window.matchMedia` for `(min-width: Nrem)` queries, at 16 px per rem. Unknown queries do not match. */
export function mockViewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string): MediaQueryList => {
    const rem = /\(min-width:\s*([\d.]+)rem\)/.exec(query);
    const matches = rem !== null && width >= Number(rem[1]) * REM_PX;
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    };
  });
}
