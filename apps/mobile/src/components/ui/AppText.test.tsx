import { render, screen } from '@testing-library/react-native';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { AppText, type AppTextVariant } from './AppText';
import { Button } from './Button';
import { isTextColor, isTextSize } from './textClasses';

/*
 * Uniwind does not resolve conflicting utilities by their order in `className`: for each style property
 * it keeps the rule that comes last in the generated Tailwind CSS. Tailwind emits `text-ink` after
 * `text-brand-*`, `text-danger` and `text-disabled-ink`, and `text-base` after `text-3xl`, so a variant
 * default next to a caller's class silently wins on device. AppText must emit one color and one size.
 */
function classesOf(text: string) {
  return (screen.getByText(text).props.className as string).split(/\s+/);
}
const colors = (classes: string[]) => classes.filter(isTextColor);
const sizes = (classes: string[]) => classes.filter(isTextSize);

test.each<[AppTextVariant, string]>([
  ['body', 'text-brand-primary-contrast'],
  ['title', 'text-brand-primary-contrast'],
  ['title', 'text-brand-navy'],
  ['caption', 'text-danger'],
  ['caption', 'text-ink'],
  ['label', 'text-disabled-ink'],
])('a %s with %s carries only the caller color', async (variant, color) => {
  await render(
    <AppText variant={variant} className={`text-center ${color}`}>
      x
    </AppText>,
  );
  expect(colors(classesOf('x'))).toEqual([color]);
  expect(classesOf('x')).toContain('text-center');
});

test('a caller size replaces the variant size', async () => {
  await render(<AppText className="text-3xl text-brand-primary-contrast">P</AppText>);
  expect(sizes(classesOf('P'))).toEqual(['text-3xl']);
});

test('without overrides the variant defaults apply', async () => {
  await render(
    <AppText variant="caption" className="text-center">
      x
    </AppText>,
  );
  expect(colors(classesOf('x'))).toEqual(['text-ink-muted']);
  expect(sizes(classesOf('x'))).toEqual(['text-sm']);
});

test('state-prefixed classes do not drop the defaults', async () => {
  await render(<AppText className="active:text-brand-navy">x</AppText>);
  expect(colors(classesOf('x'))).toEqual(['text-ink']);
});

/** The style the classes resolve to on native: the real global.css through Tailwind, last rule wins (see the script). */
function resolvedStyle(classes: string[]): Record<string, string> {
  const script = path.join(__dirname, '../../testing/tailwind-cascade.mjs');
  const run = spawnSync(process.execPath, [script, ...classes], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout);
}

test('the primary button label resolves to white, at the base size', async () => {
  await render(<Button variant="primary" label="Reservar" />);
  expect(resolvedStyle(classesOf('Reservar'))).toMatchObject({ color: '#ffffff', 'font-size': '1rem' });
}, 20_000);

test('a body text with a 3xl override resolves to the 3xl size', async () => {
  await render(<AppText className="text-3xl text-brand-primary-contrast">P</AppText>);
  expect(resolvedStyle(classesOf('P'))).toMatchObject({ color: '#ffffff', 'font-size': '1.875rem' });
}, 20_000);
