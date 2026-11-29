import { describe, expect, test } from 'vitest';
import { codeParam } from './spaceParam';

describe('codeParam', () => {
  test('upper-cases a valid code and trims it', () => {
    expect(codeParam('e087')).toBe('E087');
    expect(codeParam(' N2 ')).toBe('N2');
  });
  test('ignores arrays, undefined, empty and pattern failures', () => {
    expect(codeParam(['E087', 'E088'])).toBeUndefined();
    expect(codeParam(undefined)).toBeUndefined();
    expect(codeParam('')).toBeUndefined();
    expect(codeParam('   ')).toBeUndefined();
    expect(codeParam('E 087')).toBeUndefined();
    expect(codeParam('A'.repeat(11))).toBeUndefined();
    expect(codeParam('<script>')).toBeUndefined();
  });
});
