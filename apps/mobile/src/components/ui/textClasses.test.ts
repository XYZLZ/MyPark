import { readFileSync } from 'node:fs';
import path from 'node:path';

import { isTextColor, isTextSize, withTextDefaults } from './textClasses';

test.each([
  'text-xs',
  'text-base',
  'text-9xl',
  'text-sm/6',
  'text-lg/[1.4]',
  'text-[13px]',
  'text-[1.5rem]',
  'text-[2em]',
  'text-[length:var(--size)]',
  '!text-sm',
  'text-sm!',
])('%s is a size, not a color', (c) => {
  expect(isTextSize(c)).toBe(true);
  expect(isTextColor(c)).toBe(false);
});

test.each(['text-white', 'text-white/80', 'text-white!', '!text-white', 'text-[#fff]', 'text-brand-primary-contrast', 'text-ink'])(
  '%s is a color, not a size',
  (c) => {
    expect(isTextColor(c)).toBe(true);
    expect(isTextSize(c)).toBe(false);
  },
);

test.each(['text-center', 'text-right', 'text-ellipsis', 'text-wrap', 'text-nowrap', 'text-shadow-md', 'text-shadow-lg/50', 'active:text-white', 'font-barlow-bold'])(
  '%s is neither a size nor a color',
  (c) => {
    expect(isTextSize(c)).toBe(false);
    expect(isTextColor(c)).toBe(false);
  },
);

// Drift guard: every `--text-<name>` size token the app can use (Tailwind's theme plus ours) must count as a size.
test('every --text-* theme token is recognised as a size', () => {
  const sources = [
    path.join(__dirname, '../../global.css'),
    require.resolve('tailwindcss/theme.css'),
  ].map((file) => readFileSync(file, 'utf8'));
  const names = new Set(sources.flatMap((css) => [...css.matchAll(/--text-([a-z0-9-]+)\s*:/g)].map((m) => m[1]!)));
  const sizes = [...names].filter((name) => !name.includes('--') && !name.endsWith('-line-height') && !name.startsWith('shadow'));
  expect(sizes.length).toBeGreaterThanOrEqual(13);
  for (const name of sizes) expect([name, isTextSize(`text-${name}`)]).toEqual([name, true]);
});

test('withTextDefaults drops only the defaults the caller overrides', () => {
  const defaults = { size: 'text-base', color: 'text-ink' };
  expect(withTextDefaults(defaults, 'text-center')).toBe('text-base text-ink text-center');
  expect(withTextDefaults(defaults, 'text-white/80 text-center')).toBe('text-base text-white/80 text-center');
  expect(withTextDefaults(defaults, 'text-sm/6')).toBe('text-ink text-sm/6');
  expect(withTextDefaults(defaults, '!text-sm text-[#fff]')).toBe('!text-sm text-[#fff]');
  expect(withTextDefaults(defaults, 'active:text-white text-shadow-md')).toBe('text-base text-ink active:text-white text-shadow-md');
  expect(withTextDefaults(defaults, undefined)).toBe('text-base text-ink');
});
