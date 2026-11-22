import { render, screen } from '@testing-library/react-native';

import { AppText, type AppTextVariant } from './AppText';

/*
 * Uniwind does not resolve conflicting utilities by their order in `className`: for each style property
 * it keeps the rule that comes last in the generated Tailwind CSS. Tailwind emits `text-ink` after
 * `text-brand-*`, `text-danger` and `text-disabled-ink`, and `text-base` after `text-3xl`, so a variant
 * default next to a caller's class silently wins on device. AppText must emit one color and one size.
 */
const SIZE = /^text-(xs|sm|base|lg|[2-9]?xl)$/;
const NOT_COLOR = /^text-(xs|sm|base|lg|[2-9]?xl|left|center|right|justify|start|end)$/;

function classesOf(text: string) {
  return (screen.getByText(text).props.className as string).split(/\s+/);
}
const colors = (classes: string[]) => classes.filter((c) => c.startsWith('text-') && !NOT_COLOR.test(c));
const sizes = (classes: string[]) => classes.filter((c) => SIZE.test(c));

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
