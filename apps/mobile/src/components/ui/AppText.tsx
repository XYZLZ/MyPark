import { Text, type TextProps } from 'react-native';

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

const VARIANT_SIZE = {
  display: 'text-3xl',
  title: 'text-xl',
  body: 'text-base',
  label: 'text-base',
  caption: 'text-sm',
} as const;

const VARIANT_COLOR = {
  display: 'text-ink',
  title: 'text-ink',
  body: 'text-ink',
  label: 'text-ink',
  caption: 'text-ink-muted',
} as const;

/*
 * Uniwind does not let the later class in `className` win: per style property it keeps the rule that
 * comes last in the generated Tailwind CSS. There `text-ink` follows `text-brand-*`, `text-danger` and
 * `text-disabled-ink`, and `text-base` follows `text-3xl`, so a default next to a caller's class would
 * override it on device. The default is dropped whenever the caller sets its own (state prefixes such
 * as `active:` do not count: they only apply in that state).
 */
const SIZE = /^text-(xs|sm|base|lg|[2-9]?xl|\[\d[^\]]*\])$/;
const NOT_COLOR = /^text-(xs|sm|base|lg|[2-9]?xl|\[\d[^\]]*\]|left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$/;

export type AppTextWeight = keyof typeof WEIGHT_CLASS;
export type AppTextVariant = keyof typeof VARIANT_SIZE;

type Props = TextProps & { weight?: AppTextWeight; variant?: AppTextVariant };

function textClasses(weight: AppTextWeight, variant: AppTextVariant, className: string | undefined) {
  const own = className ? className.split(/\s+/).filter(Boolean) : [];
  const ownSize = own.some((c) => SIZE.test(c));
  const ownColor = own.some((c) => c.startsWith('text-') && !NOT_COLOR.test(c));
  return [WEIGHT_CLASS[weight], ownSize ? null : VARIANT_SIZE[variant], ownColor ? null : VARIANT_COLOR[variant], ...own]
    .filter(Boolean)
    .join(' ');
}

/** Text that follows the user's font scale. Only plates cap it, so they stay legible (spec §11). */
export function AppText({ weight = 'regular', variant = 'body', className, maxFontSizeMultiplier, ...rest }: Props) {
  return (
    <Text
      className={textClasses(weight, variant, className)}
      maxFontSizeMultiplier={maxFontSizeMultiplier ?? (weight === 'plate' ? 1.3 : undefined)}
      {...rest}
    />
  );
}
