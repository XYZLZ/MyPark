import { Text, type TextProps } from 'react-native';

import { withTextDefaults } from './textClasses';

/*
 * Uniwind maps `--font-*` to one family name, so each weight is its own family (spec §9.4).
 * Class names are literal: Uniwind cannot see dynamically built ones.
 */
const WEIGHT_CLASS = {
  regular: 'font-barlow-regular',
  medium: 'font-barlow-medium',
  semibold: 'font-barlow-semibold',
  bold: 'font-barlow-bold',
  plate: 'font-plate',
} as const;

/** Defaults only: a caller's own size or color replaces them (see textClasses.ts for why). */
const VARIANT_DEFAULTS = {
  display: { size: 'text-3xl', color: 'text-ink' },
  title: { size: 'text-xl', color: 'text-ink' },
  body: { size: 'text-base', color: 'text-ink' },
  label: { size: 'text-base', color: 'text-ink' },
  caption: { size: 'text-sm', color: 'text-ink-muted' },
} as const;

export type AppTextWeight = keyof typeof WEIGHT_CLASS;
export type AppTextVariant = keyof typeof VARIANT_DEFAULTS;

type Props = TextProps & { weight?: AppTextWeight; variant?: AppTextVariant };

/** Text that follows the user's font scale. Only plates cap it, so they stay legible (spec §11). */
export function AppText({ weight = 'regular', variant = 'body', className, maxFontSizeMultiplier, ...rest }: Props) {
  return (
    <Text
      className={`${WEIGHT_CLASS[weight]} ${withTextDefaults(VARIANT_DEFAULTS[variant], className)}`}
      maxFontSizeMultiplier={maxFontSizeMultiplier ?? (weight === 'plate' ? 1.3 : undefined)}
      {...rest}
    />
  );
}
