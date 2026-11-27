import { describe, expect, test } from 'vitest';
import { lotToday, presetRange, rangeFromSearchParams, rangeToSearch, validateCustom } from './range';

const TODAY = '2026-11-26';

describe('range', () => {
  test('presetRange: 8w on 2026-11-26 → 2026-10-02..2026-11-26; 7d → 2026-11-20; today → 2026-11-26 both', () => {
    expect(presetRange('8w', TODAY)).toEqual({ preset: '8w', from: '2026-10-02', to: TODAY });
    expect(presetRange('7d', TODAY)).toEqual({ preset: '7d', from: '2026-11-20', to: TODAY });
    expect(presetRange('today', TODAY)).toEqual({ preset: 'today', from: TODAY, to: TODAY });
  });

  test('lotToday at 2026-11-27T03:30Z is 2026-11-26', () => {
    expect(lotToday(new Date('2026-11-27T03:30:00Z'))).toBe('2026-11-26');
    expect(lotToday(new Date('2026-11-27T04:00:00Z'))).toBe('2026-11-27');
  });

  test('validateCustom: 2026-11-24..2026-11-23 → order; 2025-11-25..2026-11-26 → too_long; ..2026-11-27 → future', () => {
    expect(validateCustom('2026-11-24', '2026-11-23', TODAY)).toBe('order');
    expect(validateCustom('2025-11-25', '2026-11-26', TODAY)).toBe('too_long');
    expect(validateCustom('2026-11-20', '2026-11-27', TODAY)).toBe('future');
    expect(validateCustom('2025-11-26', '2026-11-26', TODAY)).toBeNull();
    expect(validateCustom('2026-11-26', '2026-11-26', TODAY)).toBeNull();
  });

  test('a double violation reports the first problem in the server order', () => {
    expect(validateCustom('2026-11-28', '2026-11-27', TODAY)).toBe('order');
    expect(validateCustom('2025-01-01', '2026-11-27', TODAY)).toBe('too_long');
  });

  test('rangeFromSearchParams reads presets and custom ranges; anything invalid falls back to 8w', () => {
    const read = (query: string) => rangeFromSearchParams(new URLSearchParams(query), TODAY);
    expect(read('range=7d').from).toBe('2026-11-20');
    expect(read('from=2026-11-01&to=2026-11-10')).toEqual({ preset: 'custom', from: '2026-11-01', to: '2026-11-10' });
    for (const bad of ['', 'range=bogus', 'from=2026-11-10&to=2026-11-01', 'from=2026-11-01&to=2026-12-01', 'from=nope&to=2026-11-01', 'from=2026-13-45&to=2026-11-01']) {
      expect(read(bad)).toEqual({ preset: '8w', from: '2026-10-02', to: TODAY });
    }
  });

  test('rangeToSearch round-trips', () => {
    for (const range of [presetRange('7d', TODAY), { preset: 'custom' as const, from: '2026-11-01', to: '2026-11-10' }]) {
      expect(rangeFromSearchParams(new URLSearchParams(rangeToSearch(range)), TODAY)).toEqual(range);
    }
  });
});
