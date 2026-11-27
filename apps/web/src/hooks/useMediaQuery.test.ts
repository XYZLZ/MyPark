import { act, renderHook } from '@testing-library/react';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { useMediaQuery } from './useMediaQuery';

afterEach(() => vi.unstubAllGlobals());

function Probe({ serverValue }: { serverValue?: boolean }) {
  return createElement('span', null, String(useMediaQuery('(min-width: 48rem)', serverValue)));
}

describe('useMediaQuery', () => {
  test('true without matchMedia and on the server; follows a change event', () => {
    expect(typeof window.matchMedia).toBe('undefined');
    expect(renderHook(() => useMediaQuery('(min-width: 48rem)')).result.current).toBe(true);
    expect(renderToString(createElement(Probe))).toContain('true');
    expect(renderToString(createElement(Probe, { serverValue: false }))).toContain('false');

    let matches = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return matches;
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }));
    const { result, unmount } = renderHook(() => useMediaQuery('(min-width: 48rem)'));
    expect(result.current).toBe(false);
    act(() => {
      matches = true;
      listeners.forEach((fn) => fn());
    });
    expect(result.current).toBe(true);
    unmount();
    expect(listeners.size).toBe(0);
  });
});
