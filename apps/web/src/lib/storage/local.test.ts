import { act, renderHook } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { clearStoredMemory, readStored, useStoredValue, writeStored } from './local';

const asNumber = (raw: unknown) => (typeof raw === 'number' ? raw : null);

beforeEach(() => {
  window.localStorage.clear();
  clearStoredMemory();
});
afterEach(() => vi.restoreAllMocks());

describe('readStored and writeStored', () => {
  test('round-trips JSON', () => {
    writeStored('k', { a: 1 });
    expect(window.localStorage.getItem('k')).toBe('{"a":1}');
    expect(readStored('k', (raw) => raw)).toEqual({ a: 1 });
  });

  test('a missing key, invalid JSON or a rejected value read as null', () => {
    expect(readStored('missing', asNumber)).toBeNull();
    window.localStorage.setItem('bad', '{oops');
    expect(readStored('bad', asNumber)).toBeNull();
    window.localStorage.setItem('str', '"x"');
    expect(readStored('str', asNumber)).toBeNull();
  });

  test('a parser that throws reads as null', () => {
    window.localStorage.setItem('k', '1');
    expect(
      readStored('k', () => {
        throw new Error('boom');
      }),
    ).toBeNull();
  });

  test('a failing storage is swallowed and the value stays in memory', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => writeStored('k', 7)).not.toThrow();
    expect(readStored('k', asNumber)).toBe(7);
    expect(readStored('other', asNumber)).toBeNull();
  });
});

describe('useStoredValue', () => {
  test('reads the stored value, falls back on junk and updates on set', () => {
    window.localStorage.setItem('n', '5');
    const { result } = renderHook(() => useStoredValue('n', asNumber, 1));
    expect(result.current[0]).toBe(5);
    act(() => result.current[1](9));
    expect(result.current[0]).toBe(9);
    expect(window.localStorage.getItem('n')).toBe('9');

    window.localStorage.setItem('junk', '"x"');
    expect(renderHook(() => useStoredValue('junk', asNumber, 1)).result.current[0]).toBe(1);
  });

  test('still works in memory when storage throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const { result } = renderHook(() => useStoredValue('m', asNumber, 1));
    act(() => result.current[1](4));
    expect(result.current[0]).toBe(4);
  });

  test('the server render uses the fallback', () => {
    window.localStorage.setItem('s', '100');
    function Probe() {
      return createElement('span', null, String(useStoredValue('s', asNumber, 25)[0]));
    }
    expect(renderToString(createElement(Probe))).toContain('25');
  });
});
